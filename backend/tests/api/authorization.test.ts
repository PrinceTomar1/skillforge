import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../../src/app";
import { resetDatabase, testPrisma } from "../helpers";

// Regression tests for access-control and input-handling gaps found in a
// full review: each one used to either succeed when it shouldn't, or 500.

const app = createApp();

async function registerAgent(role: "STUDENT" | "INSTRUCTOR", email: string) {
  const agent = request.agent(app);
  await agent.post("/api/auth/register").send({ name: "Test User", email, password: "password123", role });
  return agent;
}

async function setUpCourse(email: string, title: string) {
  const instructor = await registerAgent("INSTRUCTOR", email);
  const course = (
    await instructor.post("/api/courses").send({
      title,
      description: "A course used by the authorization regression tests.",
      category: "Test",
      level: "BEGINNER",
    })
  ).body.course;
  await instructor.patch(`/api/courses/${course.id}`).send({ isPublished: true });
  const module = (await instructor.post(`/api/courses/${course.id}/modules`).send({ title: "Module 1" })).body.module;
  const lesson = (
    await instructor.post(`/api/lessons/modules/${module.id}/lessons`).send({ title: "Lesson 1", content: "Secret lesson content about owls." })
  ).body.lesson;
  const quiz = (await instructor.post(`/api/quizzes/lessons/${lesson.id}`).send({ title: "Quiz 1", passingScore: 50 })).body.quiz;
  const question = (
    await instructor.post(`/api/quizzes/${quiz.id}/questions`).send({ prompt: "2 + 2 = ?", options: ["3", "4", "5", "6"], correctOption: 1 })
  ).body.question;
  const question2 = (
    await instructor.post(`/api/quizzes/${quiz.id}/questions`).send({ prompt: "3 + 3 = ?", options: ["6", "7", "8", "9"], correctOption: 0 })
  ).body.question;
  return { instructor, course, module, lesson, quiz, questions: [question, question2] };
}

describe("Authorization and input regressions", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await testPrisma.$disconnect();
  });

  it("does not let an instructor reorder another instructor's modules or lessons", async () => {
    const victim = await setUpCourse("victim@example.com", "Victim Course");
    const attacker = await setUpCourse("attacker@example.com", "Attacker Course");

    const modRes = await attacker.instructor.post(`/api/courses/${attacker.course.id}/modules/reorder`).send({ orderedIds: [victim.module.id] });
    expect(modRes.status).toBe(400);

    const lessonRes = await attacker.instructor
      .post(`/api/lessons/modules/${attacker.module.id}/lessons/reorder`)
      .send({ orderedIds: [victim.lesson.id] });
    expect(lessonRes.status).toBe(400);

    // The owner can still reorder their own.
    const ok = await victim.instructor.post(`/api/courses/${victim.course.id}/modules/reorder`).send({ orderedIds: [victim.module.id] });
    expect(ok.status).toBe(204);
  });

  it("does not let an instructor regenerate (and so delete) AI quizzes on another instructor's lesson", async () => {
    const victim = await setUpCourse("victim@example.com", "Victim Course");
    const attacker = await registerAgent("INSTRUCTOR", "attacker@example.com");
    const res = await attacker.post(`/api/quizzes/lessons/${victim.lesson.id}/generate`).send({});
    expect(res.status).toBe(403);
  });

  it("only lets the owning instructor list a course's documents", async () => {
    const victim = await setUpCourse("victim@example.com", "Victim Course");
    const other = await registerAgent("INSTRUCTOR", "other@example.com");
    const student = await registerAgent("STUDENT", "student@example.com");

    expect((await victim.instructor.get(`/api/documents/course/${victim.course.id}`)).status).toBe(200);
    expect((await other.get(`/api/documents/course/${victim.course.id}`)).status).toBe(403);
    expect((await student.get(`/api/documents/course/${victim.course.id}`)).status).toBe(403);
  });

  it("requires enrollment to read the resume lesson, take a quiz, or use the AI Tutor", async () => {
    const { course, quiz } = await setUpCourse("teacher@example.com", "Gated Course");
    const student = await registerAgent("STUDENT", "student@example.com");

    expect((await student.get(`/api/enrollments/${course.id}/resume`)).status).toBe(403);
    expect((await student.get(`/api/quizzes/${quiz.id}`)).status).toBe(403);
    expect((await student.post(`/api/quizzes/${quiz.id}/attempts`)).status).toBe(403);
    expect((await student.post("/api/ai/tutor/ask").send({ courseId: course.id, message: "owls?" })).status).toBe(403);
    expect((await student.post("/api/ai/resources/generate").send({ courseId: course.id, type: "SUMMARY" })).status).toBe(403);

    await student.post("/api/enrollments").send({ courseId: course.id });

    const resume = await student.get(`/api/enrollments/${course.id}/resume`);
    expect(resume.status).toBe(200);
    expect(resume.body.lesson.title).toBe("Lesson 1");
    expect((await student.get(`/api/quizzes/${quiz.id}`)).status).toBe(200);
    expect((await student.post(`/api/quizzes/${quiz.id}/attempts`)).status).toBe(201);
    expect((await student.post("/api/ai/tutor/ask").send({ courseId: course.id, message: "owls?" })).status).toBe(200);
  });

  it("scores each question at most once and ignores answers to questions outside the quiz", async () => {
    const { course, quiz, questions } = await setUpCourse("teacher@example.com", "Score Course");
    const other = await setUpCourse("other@example.com", "Other Course");
    const student = await registerAgent("STUDENT", "student@example.com");
    await student.post("/api/enrollments").send({ courseId: course.id });

    const attempt = (await student.post(`/api/quizzes/${quiz.id}/attempts`)).body.attempt;
    const res = await student.post(`/api/quizzes/attempts/${attempt.id}/submit`).send({
      answers: [
        { questionId: questions[0].id, selectedOption: 1 },
        { questionId: questions[0].id, selectedOption: 1 },
        { questionId: questions[0].id, selectedOption: 1 },
        { questionId: other.questions[0].id, selectedOption: 1 },
        { questionId: "not-a-real-question", selectedOption: 0 },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.result.correctCount).toBe(1);
    expect(res.body.result.score).toBe(50);
  });

  it("lets an instructor clear a quiz time limit", async () => {
    const { instructor, quiz } = await setUpCourse("teacher@example.com", "Timer Course");
    await instructor.patch(`/api/quizzes/${quiz.id}`).send({ timeLimitSeconds: 300 });

    const res = await instructor.patch(`/api/quizzes/${quiz.id}`).send({ passingScore: 70, timeLimitSeconds: null });
    expect(res.status).toBe(200);
    expect(res.body.quiz.timeLimitSeconds).toBeNull();
  });

  it("returns 404, not 500, for ids that don't exist", async () => {
    const instructor = await registerAgent("INSTRUCTOR", "teacher@example.com");
    expect((await instructor.patch("/api/courses/modules/does-not-exist").send({ title: "New title" })).status).toBe(404);
    expect((await instructor.delete("/api/lessons/does-not-exist")).status).toBe(404);
    expect((await instructor.get("/api/quizzes/does-not-exist/edit")).status).toBe(404);
  });

  it("ignores an unknown level filter instead of erroring", async () => {
    await setUpCourse("teacher@example.com", "Filter Course");
    const res = await request(app).get("/api/courses?level=EXPERT");
    expect(res.status).toBe(200);
    expect(res.body.courses.length).toBe(1);
  });

  it("removes a lesson's ingested material when its content is cleared", async () => {
    const { instructor, lesson } = await setUpCourse("teacher@example.com", "Ingest Course");
    expect(await testPrisma.document.count({ where: { lessonId: lesson.id, sourceType: "LESSON_CONTENT" } })).toBe(1);

    await instructor.patch(`/api/lessons/${lesson.id}`).send({ content: "" });
    expect(await testPrisma.document.count({ where: { lessonId: lesson.id, sourceType: "LESSON_CONTENT" } })).toBe(0);
  });

  it("refuses to delete a lesson's own indexed text, but allows deleting uploads", async () => {
    const { instructor, course, lesson } = await setUpCourse("teacher@example.com", "Docs Course");
    const lessonDoc = await testPrisma.document.findFirstOrThrow({ where: { lessonId: lesson.id, sourceType: "LESSON_CONTENT" } });
    expect((await instructor.delete(`/api/documents/${lessonDoc.id}`)).status).toBe(400);

    const upload = await instructor
      .post(`/api/documents/course/${course.id}`)
      .attach("file", Buffer.from("Barn owls hunt by sound and can catch prey in total darkness."), "notes.txt");
    expect(upload.status).toBe(201);
    expect((await instructor.delete(`/api/documents/${upload.body.document.id}`)).status).toBe(204);
  });

  it("returns a clear 413 when an upload is too large", async () => {
    const { instructor, course } = await setUpCourse("teacher@example.com", "Upload Course");
    const big = Buffer.alloc(11 * 1024 * 1024, "a");
    const res = await instructor.post(`/api/documents/course/${course.id}`).attach("file", big, "big.txt");
    expect(res.status).toBe(413);
  });
});
