import { prisma } from "../lib/prisma";
import { ApiError } from "../utils/errors";
import { computeStreak, recentActivity } from "./activityService";

const WEAK_TOPIC_THRESHOLD = 70;

export async function getWeakTopics(userId: string) {
  const answers = await prisma.quizAnswer.findMany({
    where: { attempt: { userId } },
    include: { question: { select: { topic: true } } },
  });

  const byTopic = new Map<string, { correct: number; total: number }>();
  for (const answer of answers) {
    const topic = answer.question.topic?.trim();
    if (!topic) continue;
    const bucket = byTopic.get(topic) ?? { correct: 0, total: 0 };
    bucket.total += 1;
    if (answer.isCorrect) bucket.correct += 1;
    byTopic.set(topic, bucket);
  }

  return Array.from(byTopic.entries())
    .map(([topic, { correct, total }]) => ({
      topic,
      accuracy: Math.round((correct / total) * 100),
      attempts: total,
    }))
    .filter((t) => t.accuracy < WEAK_TOPIC_THRESHOLD && t.attempts >= 1)
    .sort((a, b) => a.accuracy - b.accuracy);
}

export async function getStudentDashboard(userId: string) {
  // These reads don't depend on each other, so they run concurrently. Course
  // progress, hours learned and the resume lesson are then worked out from
  // the loaded rows, instead of two count queries per enrolled course plus
  // three more per in-progress course (32 queries for the demo student).
  const [enrollments, completedRows, attempts, weakTopics, streak, activity] = await Promise.all([
    prisma.enrollment.findMany({
      where: { userId },
      include: {
        course: {
          include: {
            modules: {
              orderBy: { order: "asc" },
              include: { lessons: { orderBy: { order: "asc" }, select: { id: true, title: true } } },
            },
            instructor: { select: { name: true } },
          },
        },
      },
      orderBy: { lastAccessedAt: "desc" },
    }),
    prisma.lessonProgress.findMany({
      where: { userId, completed: true },
      select: { lessonId: true, lesson: { select: { durationSeconds: true } } },
    }),
    prisma.quizAttempt.findMany({
      where: { userId, submittedAt: { not: null } },
      orderBy: { submittedAt: "desc" },
      take: 10,
      include: { quiz: { select: { title: true, lesson: { select: { title: true } } } } },
    }),
    getWeakTopics(userId),
    computeStreak(userId),
    recentActivity(userId, 8),
  ]);

  const completed = new Set(completedRows.map((p) => p.lessonId));
  const lessonsByCourse = new Map(enrollments.map((e) => [e.courseId, e.course.modules.flatMap((m) => m.lessons)]));

  const courses = enrollments.map((e) => {
    const lessons = lessonsByCourse.get(e.courseId) ?? [];
    const totalLessons = lessons.length;
    const completedLessons = lessons.filter((l) => completed.has(l.id)).length;
    return {
      enrollmentId: e.id,
      course: {
        id: e.course.id,
        title: e.course.title,
        slug: e.course.slug,
        thumbnailUrl: e.course.thumbnailUrl,
        instructorName: e.course.instructor.name,
      },
      progress: { totalLessons, completedLessons, percent: totalLessons === 0 ? 0 : Math.round((completedLessons / totalLessons) * 100) },
      completedAt: e.completedAt,
      lastAccessedAt: e.lastAccessedAt,
    };
  });

  const avgScore =
    attempts.length === 0 ? null : Math.round(attempts.reduce((sum, a) => sum + a.score, 0) / attempts.length);

  const hoursLearned = Math.round((completedRows.reduce((sum, p) => sum + p.lesson.durationSeconds, 0) / 3600) * 10) / 10;

  const inProgress = courses.filter((c) => c.progress.percent < 100).sort((a, b) => (b.lastAccessedAt > a.lastAccessedAt ? 1 : -1));

  const recommendations: Array<{ type: "RESUME_LESSON" | "WEAK_TOPIC"; courseId: string; courseTitle: string; label: string; lessonId?: string }> = [];
  for (const c of inProgress.slice(0, 3)) {
    // Same rule as findResumeLesson: the first lesson not yet completed, in
    // module then lesson order, or the last lesson when all are done.
    const lessons = lessonsByCourse.get(c.course.id) ?? [];
    const lesson = lessons.find((l) => !completed.has(l.id)) ?? lessons.at(-1);
    if (lesson) {
      recommendations.push({
        type: "RESUME_LESSON",
        courseId: c.course.id,
        courseTitle: c.course.title,
        label: `Continue "${lesson.title}"`,
        lessonId: lesson.id,
      });
    }
  }
  if (weakTopics.length > 0) {
    recommendations.push({
      type: "WEAK_TOPIC",
      courseId: courses[0]?.course.id ?? "",
      courseTitle: courses[0]?.course.title ?? "",
      label: `Review "${weakTopics[0].topic}" with the AI Tutor (${weakTopics[0].accuracy}% accuracy so far)`,
    });
  }

  return {
    stats: {
      enrolledCourses: courses.length,
      completedCourses: courses.filter((c) => c.progress.percent === 100).length,
      averageQuizScore: avgScore,
      learningStreakDays: streak,
      hoursLearned,
    },
    continueLearning: inProgress[0] ?? null,
    courses,
    recentQuizAttempts: attempts.map((a) => ({
      id: a.id,
      quizTitle: a.quiz.title,
      lessonTitle: a.quiz.lesson.title,
      score: a.score,
      passed: a.passed,
      submittedAt: a.submittedAt,
    })),
    weakTopics,
    recentActivity: activity,
    recommendations,
  };
}

export async function getInstructorDashboard(instructorId: string) {
  const courses = await prisma.course.findMany({
    where: { instructorId },
    include: {
      enrollments: true,
      modules: { include: { lessons: { include: { quizzes: { include: { attempts: true } } } } } },
    },
    orderBy: { createdAt: "desc" },
  });

  const courseStats = courses.map((c) => {
    const enrollmentCount = c.enrollments.length;
    const completedCount = c.enrollments.filter((e) => e.completedAt).length;
    const attempts = c.modules.flatMap((m) => m.lessons.flatMap((l) => l.quizzes.flatMap((q) => q.attempts)));
    const submitted = attempts.filter((a) => a.submittedAt);
    const avgQuizScore =
      submitted.length === 0 ? null : Math.round(submitted.reduce((sum, a) => sum + a.score, 0) / submitted.length);

    return {
      id: c.id,
      title: c.title,
      slug: c.slug,
      isPublished: c.isPublished,
      enrollmentCount,
      completionRate: enrollmentCount === 0 ? 0 : Math.round((completedCount / enrollmentCount) * 100),
      avgQuizScore,
      lessonCount: c.modules.reduce((sum, m) => sum + m.lessons.length, 0),
      moduleCount: c.modules.length,
      createdAt: c.createdAt,
    };
  });

  const totalStudents = new Set(courses.flatMap((c) => c.enrollments.map((e) => e.userId))).size;

  return {
    stats: {
      totalCourses: courses.length,
      publishedCourses: courses.filter((c) => c.isPublished).length,
      totalStudents,
      totalEnrollments: courses.reduce((sum, c) => sum + c.enrollments.length, 0),
    },
    courses: courseStats,
  };
}

export async function getCourseAnalytics(instructorId: string, courseId: string) {
  const course = await prisma.course.findUniqueOrThrow({
    where: { id: courseId },
    include: {
      enrollments: { include: { user: { select: { id: true, name: true, email: true } } } },
      modules: { include: { lessons: { include: { quizzes: { include: { questions: true, attempts: { where: { submittedAt: { not: null } } } } } } } } },
    },
  });
  if (course.instructorId !== instructorId) throw ApiError.forbidden("You do not own this course.");

  const totalLessons = course.modules.reduce((sum, m) => sum + m.lessons.length, 0);

  // One grouped count for every student's completed lessons (it used to be
  // two count queries per enrolled student), read alongside the answers.
  const [completedByUser, allAnswers] = await Promise.all([
    prisma.lessonProgress.groupBy({
      by: ["userId"],
      where: { completed: true, lesson: { module: { courseId } } },
      _count: { _all: true },
    }),
    prisma.quizAnswer.findMany({
      where: { question: { quiz: { lesson: { module: { courseId } } } } },
      include: { question: { select: { topic: true } } },
    }),
  ]);
  const completedCount = new Map(completedByUser.map((g) => [g.userId, g._count._all]));

  const students = course.enrollments.map((e) => {
    const completedLessons = completedCount.get(e.userId) ?? 0;
    return {
      userId: e.user.id,
      name: e.user.name,
      email: e.user.email,
      progress: { totalLessons, completedLessons, percent: totalLessons === 0 ? 0 : Math.round((completedLessons / totalLessons) * 100) },
      enrolledAt: e.enrolledAt,
      completedAt: e.completedAt,
    };
  });

  const quizzes = course.modules.flatMap((m) =>
    m.lessons.flatMap((l) =>
      l.quizzes.map((q) => {
        const attempts = q.attempts;
        const avgScore = attempts.length === 0 ? null : Math.round(attempts.reduce((sum, a) => sum + a.score, 0) / attempts.length);
        const passRate = attempts.length === 0 ? null : Math.round((attempts.filter((a) => a.passed).length / attempts.length) * 100);
        return {
          quizId: q.id,
          title: q.title,
          lessonTitle: l.title,
          questionCount: q.questions.length,
          attemptCount: attempts.length,
          avgScore,
          passRate,
        };
      }),
    ),
  );

  const topicAccuracy = new Map<string, { correct: number; total: number }>();
  for (const a of allAnswers) {
    const topic = a.question.topic?.trim();
    if (!topic) continue;
    const bucket = topicAccuracy.get(topic) ?? { correct: 0, total: 0 };
    bucket.total += 1;
    if (a.isCorrect) bucket.correct += 1;
    topicAccuracy.set(topic, bucket);
  }

  return {
    course: { id: course.id, title: course.title, isPublished: course.isPublished, totalLessons, moduleCount: course.modules.length },
    students,
    quizzes,
    topicBreakdown: Array.from(topicAccuracy.entries()).map(([topic, { correct, total }]) => ({
      topic,
      accuracy: Math.round((correct / total) * 100),
      totalAnswers: total,
    })),
  };
}
