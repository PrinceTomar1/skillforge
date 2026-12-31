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

});
