import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../../src/app";
import { resetDatabase, testPrisma } from "../helpers";

// The demo logins are published on the landing page, so whatever one visitor
// does with them, the next visitor still needs a working demo.

const app = createApp();

async function registerAgent(role: "STUDENT" | "INSTRUCTOR", email: string) {
  const agent = request.agent(app);
  await agent.post("/api/auth/register").send({ name: "Demo Person", email, password: "password123", role });
  return agent;
}

async function setUpSampleCourse() {
  const instructor = await registerAgent("INSTRUCTOR", "demo-instructor@example.com");
  const course = (
    await instructor.post("/api/courses").send({
      title: "Sample Course",
      description: "Seeded sample content every visitor sees.",
      category: "Test",
      level: "BEGINNER",
    })
  ).body.course;
  await instructor.patch(`/api/courses/${course.id}`).send({ isPublished: true });
  const module = (await instructor.post(`/api/courses/${course.id}/modules`).send({ title: "Module 1" })).body.module;
  const lesson = (
    await instructor.post(`/api/lessons/modules/${module.id}/lessons`).send({ title: "Lesson 1", content: "Owls hunt by sound at night." })
  ).body.lesson;
  const quiz = (await instructor.post(`/api/quizzes/lessons/${lesson.id}`).send({ title: "Quiz 1" })).body.quiz;
  const question = (
    await instructor.post(`/api/quizzes/${quiz.id}/questions`).send({ prompt: "2 + 2 = ?", options: ["3", "4", "5", "6"], correctOption: 1 })
  ).body.question;

  // What the seed (and the migration, for existing databases) marks.
  await testPrisma.user.update({ where: { email: "demo-instructor@example.com" }, data: { isDemo: true } });
  await testPrisma.course.update({ where: { id: course.id }, data: { isSample: true } });
  return { instructor, course, module, lesson, quiz, question };
}

describe("Demo account protection", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it("blocks profile and password changes on demo accounts, but not on normal ones", async () => {
    const demo = await registerAgent("STUDENT", "demo-student@example.com");
    await testPrisma.user.update({ where: { email: "demo-student@example.com" }, data: { isDemo: true } });

    const rename = await demo.patch("/api/users/me").send({ name: "Vandal" });
    expect(rename.status).toBe(403);
    expect(rename.body.error).toMatch(/shared demo account/);
    expect((await demo.post("/api/users/me/password").send({ currentPassword: "password123", newPassword: "hijacked123" })).status).toBe(403);
    expect((await testPrisma.user.findUniqueOrThrow({ where: { email: "demo-student@example.com" } })).name).toBe("Demo Person");

    // The original password still works, so the published login keeps working.
    const login = await request(app).post("/api/auth/login").send({ email: "demo-student@example.com", password: "password123" });
    expect(login.status).toBe(200);
    expect(login.body.user.isDemo).toBe(true);

    const normal = await registerAgent("STUDENT", "someone@example.com");
    expect((await normal.patch("/api/users/me").send({ name: "New Name" })).status).toBe(200);
    expect((await normal.post("/api/users/me/password").send({ currentPassword: "password123", newPassword: "newpassword1" })).status).toBe(204);
  });

  it("keeps sample courses read-only for every kind of change", async () => {
    const { instructor, course, module, lesson, quiz, question } = await setUpSampleCourse();

    const attempts: Array<[string, () => request.Test]> = [
      ["rename course", () => instructor.patch(`/api/courses/${course.id}`).send({ title: "Vandalized" })],
      ["unpublish course", () => instructor.patch(`/api/courses/${course.id}`).send({ isPublished: false })],
      ["delete course", () => instructor.delete(`/api/courses/${course.id}`)],
      ["add module", () => instructor.post(`/api/courses/${course.id}/modules`).send({ title: "Extra module" })],
      ["reorder modules", () => instructor.post(`/api/courses/${course.id}/modules/reorder`).send({ orderedIds: [module.id] })],
      ["rename module", () => instructor.patch(`/api/courses/modules/${module.id}`).send({ title: "Renamed" })],
      ["delete module", () => instructor.delete(`/api/courses/modules/${module.id}`)],
      ["add lesson", () => instructor.post(`/api/lessons/modules/${module.id}/lessons`).send({ title: "Extra lesson" })],
      ["reorder lessons", () => instructor.post(`/api/lessons/modules/${module.id}/lessons/reorder`).send({ orderedIds: [lesson.id] })],
      ["edit lesson", () => instructor.patch(`/api/lessons/${lesson.id}`).send({ content: "Defaced" })],
      ["delete lesson", () => instructor.delete(`/api/lessons/${lesson.id}`)],
      ["add quiz", () => instructor.post(`/api/quizzes/lessons/${lesson.id}`).send({ title: "Another quiz" })],
      ["generate AI quiz", () => instructor.post(`/api/quizzes/lessons/${lesson.id}/generate`).send({})],
      ["edit quiz", () => instructor.patch(`/api/quizzes/${quiz.id}`).send({ title: "Renamed quiz" })],
      ["delete quiz", () => instructor.delete(`/api/quizzes/${quiz.id}`)],
      ["add question", () => instructor.post(`/api/quizzes/${quiz.id}/questions`).send({ prompt: "New question?", options: ["a", "b", "c", "d"], correctOption: 0 })],
      ["edit question", () => instructor.patch(`/api/quizzes/questions/${question.id}`).send({ prompt: "Changed?" })],
      ["delete question", () => instructor.delete(`/api/quizzes/questions/${question.id}`)],
      ["upload document", () => instructor.post(`/api/documents/course/${course.id}`).attach("file", Buffer.from("Extra notes about owls and their hearing."), "notes.txt")],
    ];
    const statuses: Record<string, number> = {};
    for (const [name, send] of attempts) statuses[name] = (await send()).status;
    expect(statuses).toEqual(Object.fromEntries(attempts.map(([name]) => [name, 403])));

    const after = await testPrisma.course.findUniqueOrThrow({ where: { id: course.id }, include: { modules: { include: { lessons: true } } } });
    expect(after.title).toBe("Sample Course");
    expect(after.isPublished).toBe(true);
    expect(after.modules).toHaveLength(1);
    expect(after.modules[0].lessons[0].content).toBe("Owls hunt by sound at night.");
  });

  it("still lets the demo instructor look at sample courses and fully use courses they create", async () => {
    const { instructor, course, quiz } = await setUpSampleCourse();

    expect((await instructor.get(`/api/courses/instructor/${course.id}/full`)).body.course.isSample).toBe(true);
    expect((await instructor.get(`/api/quizzes/${quiz.id}/edit`)).body.quiz.lesson.module.course.isSample).toBe(true);
    expect((await instructor.get(`/api/documents/course/${course.id}`)).status).toBe(200);
    expect((await instructor.get(`/api/analytics/instructor/courses/${course.id}`)).status).toBe(200);

    const own = (
      await instructor.post("/api/courses").send({ title: "My Own Course", description: "Created by a visitor to try things out.", category: "Test", level: "BEGINNER" })
    ).body.course;
    expect(own.isSample).toBe(false);
    expect((await instructor.post(`/api/courses/${own.id}/modules`).send({ title: "Module A" })).status).toBe(201);
    expect((await instructor.patch(`/api/courses/${own.id}`).send({ isPublished: true })).status).toBe(200);
    expect((await instructor.delete(`/api/courses/${own.id}`)).status).toBe(204);
  });
});
