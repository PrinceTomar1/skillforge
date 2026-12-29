-- Shared demo accounts (their logins are published for visitors) and the
-- seeded sample courses, so one visitor can't break the demo for the next.
ALTER TABLE "User" ADD COLUMN "isDemo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Course" ADD COLUMN "isSample" BOOLEAN NOT NULL DEFAULT false;

-- Mark the accounts created by prisma/seed.ts in existing databases.
UPDATE "User" SET "isDemo" = true
WHERE "email" IN (
  'instructor@skillforge.dev',
  'david.kim@skillforge.dev',
  'student@skillforge.dev',
  'priya.patel@example.com',
  'jordan.lee@example.com',
  'maria.gonzalez@example.com'
);

-- The seeded instructors' courses are the sample courses.
UPDATE "Course" SET "isSample" = true
WHERE "instructorId" IN (SELECT "id" FROM "User" WHERE "isDemo" = true);
