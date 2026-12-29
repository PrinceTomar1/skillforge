import { prisma } from "../lib/prisma";
import { ApiError } from "../utils/errors";
import { assertCanModifyCourse, assertOwnsCourse } from "./courseService";
import { ingestUploadedDocument } from "./ai/ingestion";

async function extractText(file: Express.Multer.File): Promise<string> {
  // Browsers sometimes report PDFs as application/octet-stream, so trust the
  // extension too — otherwise the binary would be stored as garbage text.
  const isPdf = file.mimetype === "application/pdf" || /\.pdf$/i.test(file.originalname);
  let text: string;
  if (isPdf) {
    const pdfParse = (await import("pdf-parse")).default;
    try {
      text = (await pdfParse(file.buffer)).text;
    } catch (err) {
      // A corrupt or encrypted PDF is a problem with the upload, not a server fault.
      console.error("PDF text extraction failed:", err);
      throw ApiError.badRequest("Couldn't read this PDF. It may be corrupted, encrypted, or scanned images without text.");
    }
  } else {
    text = file.buffer.toString("utf-8");
  }
  // Postgres text columns reject NUL bytes, which some PDFs contain.
  return text.split("\u0000").join("");
}

export async function uploadCourseDocument(params: {
  instructorId: string;
  courseId: string;
  lessonId?: string;
  file: Express.Multer.File;
}) {
  await assertCanModifyCourse(params.instructorId, params.courseId);
  if (params.lessonId) {
    const lesson = await prisma.lesson.findFirst({ where: { id: params.lessonId, module: { courseId: params.courseId } } });
    if (!lesson) throw ApiError.badRequest("That lesson isn't part of this course.");
  }

  const allowed = ["application/pdf", "text/plain", "text/markdown"];
  if (!allowed.includes(params.file.mimetype) && !params.file.originalname.match(/\.(pdf|txt|md)$/i)) {
    throw ApiError.badRequest("Only PDF, TXT, or Markdown files are supported.");
  }

  const rawText = await extractText(params.file);
  if (rawText.trim().length < 20) {
    throw ApiError.badRequest("Could not extract meaningful text from this file.");
  }

  const documentId = await ingestUploadedDocument({
    courseId: params.courseId,
    lessonId: params.lessonId,
    title: params.file.originalname,
    rawText,
  });

  return prisma.document.findUniqueOrThrow({ where: { id: documentId } });
}

export async function listCourseDocuments(instructorId: string, courseId: string) {
  await assertOwnsCourse(instructorId, courseId);
  return prisma.document.findMany({
    where: { courseId },
    orderBy: { createdAt: "desc" },
    include: { lesson: { select: { title: true } }, _count: { select: { chunks: true } } },
  });
}

export async function deleteDocument(instructorId: string, documentId: string) {
  const document = await prisma.document.findUniqueOrThrow({ where: { id: documentId } });
  await assertCanModifyCourse(instructorId, document.courseId);
  // A lesson's own text is re-indexed whenever the lesson is saved; deleting
  // it here would quietly drop that lesson from the AI Tutor.
  if (document.sourceType === "LESSON_CONTENT") {
    throw ApiError.badRequest("This is a lesson's own text. Edit or delete the lesson to change it.");
  }
  await prisma.document.delete({ where: { id: documentId } });
}
