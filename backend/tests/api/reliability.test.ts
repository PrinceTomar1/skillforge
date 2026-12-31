import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../../src/app";
import { resetDatabase, testPrisma } from "../helpers";

const app = createApp();

async function registerAgent(role: "STUDENT" | "INSTRUCTOR", email: string) {
  const agent = request.agent(app);
  await agent.post("/api/auth/register").send({ name: "Test User", email, password: "password123", role });
  return agent;
}

// Fail with the response itself when a setup step doesn't create what it should.
function created<T>(res: request.Response, key: string): T {
  if (res.status !== 201 || !res.body[key]) throw new Error(`setup step failed: HTTP ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
  return res.body[key] as T;
}

// A published course with two modules and three lessons (10, 20 and 30 minutes).
async function setUpCourse() {
  const instructor = await registerAgent("INSTRUCTOR", "teacher@example.com");
  const course = created<{ id: string }>(
    await instructor.post("/api/courses").send({ title: "Reliability Course", description: "Used by the reliability tests.", category: "Test", level: "BEGINNER" }),
    "course",
  );
  await instructor.patch(`/api/courses/${course.id}`).send({ isPublished: true });
  const m1 = created<{ id: string }>(await instructor.post(`/api/courses/${course.id}/modules`).send({ title: "Module 1" }), "module");
  const m2 = created<{ id: string }>(await instructor.post(`/api/courses/${course.id}/modules`).send({ title: "Module 2" }), "module");
  const l1 = created<{ id: string }>(await instructor.post(`/api/lessons/modules/${m1.id}/lessons`).send({ title: "Lesson 1", durationSeconds: 600 }), "lesson");
  const l2 = created<{ id: string }>(await instructor.post(`/api/lessons/modules/${m1.id}/lessons`).send({ title: "Lesson 2", durationSeconds: 1200 }), "lesson");
  const l3 = created<{ id: string }>(await instructor.post(`/api/lessons/modules/${m2.id}/lessons`).send({ title: "Lesson 3", durationSeconds: 1800 }), "lesson");
  return { instructor, course, lessons: [l1, l2, l3] };
}

describe("Reliability", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it("answers a malformed JSON body with 400, not a server error", async () => {
    const res = await request(app).post("/api/auth/login").set("Content-Type", "application/json").send('{"email": "a@b.co", "password": ');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/not valid JSON/);
  });

  it("answers a body over the 1 MB limit with 413", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ email: "a@b.co", password: "x".repeat(1_200_000) }));
    expect(res.status).toBe(413);
    expect(res.body.error).toMatch(/too large/);
  });

  it("treats simultaneous enrolls (a double-click) as one enrollment, without errors", async () => {
    const { course } = await setUpCourse();
    const student = await registerAgent("STUDENT", "student@example.com");
    const results = await Promise.all(Array.from({ length: 6 }, () => student.post("/api/enrollments").send({ courseId: course.id })));
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(201));
    expect(await testPrisma.enrollment.count({ where: { courseId: course.id } })).toBe(1);
    expect(await testPrisma.activityEvent.count({ where: { type: "ENROLLED", courseId: course.id } })).toBe(1);
  });

  it("logs a lesson completion once, however many simultaneous requests mark it", async () => {
    const { course, lessons } = await setUpCourse();
    const student = await registerAgent("STUDENT", "student@example.com");
    await student.post("/api/enrollments").send({ courseId: course.id });
    const results = await Promise.all(Array.from({ length: 6 }, () => student.post("/api/progress").send({ lessonId: lessons[0].id, completed: true })));
    expect(results.map((r) => `${r.status} ${r.body.progress?.completed ?? JSON.stringify(r.body).slice(0, 80)}`)).toEqual(Array(6).fill("200 true"));
    expect(await testPrisma.activityEvent.count({ where: { type: "LESSON_COMPLETED" } })).toBe(1);

    // Marking it incomplete and complete again is a new completion.
    await student.post("/api/progress").send({ lessonId: lessons[0].id, completed: false });
    await student.post("/api/progress").send({ lessonId: lessons[0].id, completed: true });
    expect(await testPrisma.activityEvent.count({ where: { type: "LESSON_COMPLETED" } })).toBe(2);
  });

  it("student dashboard: progress, hours learned and the lesson to resume", async () => {
    const { course, lessons } = await setUpCourse();
    const student = await registerAgent("STUDENT", "student@example.com");
    await student.post("/api/enrollments").send({ courseId: course.id });
    await student.post("/api/progress").send({ lessonId: lessons[0].id, completed: true });
    await student.post("/api/progress").send({ lessonId: lessons[2].id, completed: true });

    const res = await student.get("/api/analytics/student");
    expect(res.status).toBe(200);
    expect(res.body.courses[0].progress).toEqual({ totalLessons: 3, completedLessons: 2, percent: 67 });
    expect(res.body.stats).toMatchObject({ enrolledCourses: 1, completedCourses: 0, hoursLearned: 0.7 }); // 10 + 30 min
    expect(res.body.continueLearning.course.id).toBe(course.id);
    expect(res.body.recommendations[0]).toMatchObject({ type: "RESUME_LESSON", lessonId: lessons[1].id, label: 'Continue "Lesson 2"' });

    await student.post("/api/progress").send({ lessonId: lessons[1].id, completed: true });
    const done = (await student.get("/api/analytics/student")).body;
    expect(done.stats.completedCourses).toBe(1);
    expect(done.continueLearning).toBeNull();
  });

  it("course analytics: each student's progress in one pass", async () => {
    const { instructor, course, lessons } = await setUpCourse();
    const a = await registerAgent("STUDENT", "a@example.com");
    const b = await registerAgent("STUDENT", "b@example.com");
    await a.post("/api/enrollments").send({ courseId: course.id });
    await b.post("/api/enrollments").send({ courseId: course.id });
    await a.post("/api/progress").send({ lessonId: lessons[0].id, completed: true });

    const res = await instructor.get(`/api/analytics/instructor/courses/${course.id}`);
    expect(res.status).toBe(200);
    const byEmail = Object.fromEntries(res.body.students.map((s: { email: string; progress: unknown }) => [s.email, s.progress]));
    expect(byEmail["a@example.com"]).toEqual({ totalLessons: 3, completedLessons: 1, percent: 33 });
    expect(byEmail["b@example.com"]).toEqual({ totalLessons: 3, completedLessons: 0, percent: 0 });
  });
});
