import { prisma } from "../lib/prisma";
import { ApiError } from "../utils/errors";
import { logActivity } from "./activityService";

export async function assertEnrolled(userId: string, courseId: string, message = "Enroll in this course first.") {
  const enrollment = await prisma.enrollment.findUnique({ where: { userId_courseId: { userId, courseId } } });
  if (!enrollment) throw ApiError.forbidden(message);
  return enrollment;
}

export async function computeCourseProgress(userId: string, courseId: string) {
  const totalLessons = await prisma.lesson.count({ where: { module: { courseId } } });
  const completedLessons = await prisma.lessonProgress.count({
    where: { userId, completed: true, lesson: { module: { courseId } } },
  });
  const percent = totalLessons === 0 ? 0 : Math.round((completedLessons / totalLessons) * 100);
  return { totalLessons, completedLessons, percent };
}

export async function enrollInCourse(userId: string, courseId: string) {
  const course = await prisma.course.findUnique({ where: { id: courseId } });
  if (!course || !course.isPublished) throw ApiError.notFound("Course not found");

  const existing = await prisma.enrollment.findUnique({ where: { userId_courseId: { userId, courseId } } });
  if (existing) return existing;

  try {
    const enrollment = await prisma.enrollment.create({ data: { userId, courseId } });
    await logActivity(userId, "ENROLLED", courseId);
    return enrollment;
  } catch (err) {
    // A simultaneous request (a double-click on Enroll) created it first.
    if (typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002") {
      return prisma.enrollment.findUniqueOrThrow({ where: { userId_courseId: { userId, courseId } } });
    }
    throw err;
  }
}

export async function markLessonProgress(params: {
  userId: string;
  lessonId: string;
  completed?: boolean;
  lastPositionSeconds?: number;
}) {
  const lesson = await prisma.lesson.findUnique({
    where: { id: params.lessonId },
    include: { module: true },
  });
  if (!lesson) throw ApiError.notFound("Lesson not found");

  const enrollment = await prisma.enrollment.findUnique({
    where: { userId_courseId: { userId: params.userId, courseId: lesson.module.courseId } },
  });
  if (!enrollment) throw ApiError.forbidden("You must enroll in this course first.");

  const key = { userId_lessonId: { userId: params.userId, lessonId: params.lessonId } };
  // INSERT ... ON CONFLICT DO NOTHING: unlike upsert (read, then insert), two
  // requests arriving together can't both try to create the row (that raced
  // into a 409 for the slower one).
  await prisma.lessonProgress.createMany({
    data: [{ userId: params.userId, lessonId: params.lessonId, enrollmentId: enrollment.id, completed: false, lastPositionSeconds: params.lastPositionSeconds ?? 0 }],
    skipDuplicates: true,
  });
  if (params.lastPositionSeconds !== undefined) {
    await prisma.lessonProgress.update({ where: key, data: { lastPositionSeconds: params.lastPositionSeconds } });
  }

  // Flip `completed` with a conditional update, so that when several requests
  // arrive at once (a double-click, a video ending as the button is pressed)
  // only the one that actually changed it logs the completion. A read-then-write
  // check let every concurrent request log it (6 events for 8 clicks).
  let newlyCompleted = false;
  if (params.completed === true) {
    const { count } = await prisma.lessonProgress.updateMany({
      where: { userId: params.userId, lessonId: params.lessonId, completed: false },
      data: { completed: true, completedAt: new Date() },
    });
    newlyCompleted = count === 1;
  } else if (params.completed === false) {
    await prisma.lessonProgress.updateMany({
      where: { userId: params.userId, lessonId: params.lessonId },
      data: { completed: false, completedAt: null },
    });
  }
  const progress = await prisma.lessonProgress.findUniqueOrThrow({ where: key });

  await prisma.enrollment.update({ where: { id: enrollment.id }, data: { lastAccessedAt: new Date() } });

  if (newlyCompleted) {
    await logActivity(params.userId, "LESSON_COMPLETED", lesson.module.courseId, { lessonId: lesson.id });

    const { percent } = await computeCourseProgress(params.userId, lesson.module.courseId);
    if (percent === 100) {
      await prisma.enrollment.update({ where: { id: enrollment.id }, data: { completedAt: new Date() } });
    }
  }

  return progress;
}

export async function getCourseLessonProgress(userId: string, courseId: string) {
  return prisma.lessonProgress.findMany({
    where: { userId, lesson: { module: { courseId } } },
    select: { lessonId: true, completed: true, lastPositionSeconds: true },
  });
}

export async function findResumeLesson(userId: string, courseId: string) {
  const modules = await prisma.module.findMany({
    where: { courseId },
    orderBy: { order: "asc" },
    include: { lessons: { orderBy: { order: "asc" } } },
  });
  const lessons = modules.flatMap((m) => m.lessons);
  if (lessons.length === 0) return null;

  const progressRows = await prisma.lessonProgress.findMany({
    where: { userId, lessonId: { in: lessons.map((l) => l.id) } },
  });
  const completedIds = new Set(progressRows.filter((p) => p.completed).map((p) => p.lessonId));

  const next = lessons.find((l) => !completedIds.has(l.id));
  return next ?? lessons[lessons.length - 1];
}
