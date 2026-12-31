import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { MulterError } from "multer";
import { ApiError } from "../utils/errors";
import { env } from "../config/env";

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: "Validation failed",
      details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }

  if (err instanceof ApiError) {
    return res.status(err.statusCode).json({ error: err.message, details: err.details });
  }

  // Prisma unique constraint violation
  if (typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "P2002") {
    return res.status(409).json({ error: "A record with these details already exists." });
  }

  // Prisma "record not found" (findUniqueOrThrow / update / delete on a
  // missing id) — a bad or stale id from the client, not a server fault.
  if (typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "P2025") {
    return res.status(404).json({ error: "Resource not found" });
  }

  // Upload errors from multer (file too large, unexpected field name).
  if (err instanceof MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ error: `File is too large. The maximum upload size is ${env.maxUploadMb} MB.` });
    }
    return res.status(400).json({ error: err.message });
  }

  // express.json() rejects malformed or oversized bodies with an http error
  // carrying its own 4xx status: the client's mistake, not a server fault.
  const status = typeof err === "object" && err !== null && "status" in err ? (err as { status?: unknown }).status : undefined;
  if (typeof status === "number" && status >= 400 && status < 500) {
    const type = (err as { type?: string }).type;
    const message =
      type === "entity.parse.failed" ? "The request body is not valid JSON."
      : type === "entity.too.large" ? "The request body is too large."
      : "The request could not be processed.";
    return res.status(status).json({ error: message });
  }

  console.error("Unhandled error:", err);
  return res.status(500).json({
    error: "Something went wrong on our end. Please try again.",
    ...(env.nodeEnv === "development" ? { debug: err instanceof Error ? err.stack : err } : {}),
  });
}
