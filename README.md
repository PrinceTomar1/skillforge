# SkillForge

[![CI](https://github.com/PrinceTomar1/skillforge/actions/workflows/ci.yml/badge.svg)](https://github.com/PrinceTomar1/skillforge/actions/workflows/ci.yml)

An AI-powered learning platform I built during my internship at Celebal
Technologies. Students can browse courses, watch lessons, take quizzes and
track their progress; instructors can build courses and see how their
students are doing. The main thing I wanted to get right was the **AI Tutor**
— it's a real Retrieval-Augmented Generation (RAG) setup, not just a chatbot
with the course name in the prompt.

**Live demo:** https://skillforge-topaz-mu.vercel.app

> The API is on Render's free tier and sleeps after 15 min of inactivity, so
> the first request can take 25–30 s to wake it up. It's fast after that.

Demo logins:

| Role | Email | Password |
|---|---|---|
| Student | `student@skillforge.dev` | `Student123!` |
| Instructor | `instructor@skillforge.dev` | `Instructor123!` |

Since these logins are public, the seeded accounts can't change their profile
or password, and the four sample courses are read-only. To try editing, create
a course of your own, either from the demo instructor account or after signing
up. (The flags behind this are `User.isDemo` and `Course.isSample`; set
`isSample` to false in the database if you need to edit a sample course.)

---

## Screenshots

| | |
|---|---|
| ![Landing page](docs/screenshots/landing.png) | ![Course catalog](docs/screenshots/catalog.png) |
| Landing page | Course catalog with search and filters |
| ![Student dashboard](docs/screenshots/student-dashboard.png) | ![Progress page](docs/screenshots/progress.png) |
| Student dashboard | Progress and quiz history |
| ![Course player](docs/screenshots/course-player.png) | ![AI Tutor](docs/screenshots/ai-tutor.png) |
| Course player | AI Tutor answer with the retrieved sources |
| ![Instructor dashboard](docs/screenshots/instructor-dashboard.png) | ![Course editor](docs/screenshots/course-editor.png) |
| Instructor dashboard | Course editor |

## What it does

**Students**
- Search / filter the course catalog, enroll, watch video lessons + read notes
- Per-lesson progress that persists and rolls up into course completion
- Multiple-choice quizzes with real scoring, answer review and attempt history
- Ask the AI Tutor anything — it grounds answers in that course's material and
  cites sources when the question is covered, and still answers (clearly
  flagged as going beyond the course) when it isn't; answers stream in live
- Generate study resources (summaries, flashcards, practice questions) from the
  course content
- Dashboard with real stats: completion, quiz averages, streak, weak topics

**Instructors**
- Create / edit / publish / delete courses, manage modules and lessons
- Upload PDFs / notes that get chunked + embedded into the same RAG index
- Write quizzes by hand or generate a draft with AI and edit it
- Per-course analytics: enrollments, completion, quiz performance by topic

## Tech stack

- **Frontend:** React 18 + TypeScript + Vite, Tailwind, TanStack Query, Recharts
- **Backend:** Node + Express + TypeScript, Prisma
- **Database:** PostgreSQL + `pgvector` (same DB for relational data and vectors)
- **Auth:** JWT in an httpOnly cookie, bcrypt for passwords
- **AI:** pluggable LLM provider (Anthropic or Gemini), OpenAI embeddings with a
  local fallback so it runs with no API keys
- **Tests:** Vitest + Supertest (backend), Vitest + Testing Library (frontend),
  Playwright (one end-to-end student journey)

## Architecture

```mermaid
flowchart LR
  browser["Browser<br/>React SPA"]
  vercel["Vercel<br/>static build + /api rewrite"]
  render["Render free web service<br/>Express + Prisma (Docker)"]
  neon[("Neon Postgres<br/>+ pgvector")]
  gemini["Gemini API"]
  github["GitHub master"]
  actions["GitHub Actions<br/>CI + uptime check"]

  browser -- "pages, JS, CSS" --> vercel
  browser -- "/api/* (same origin)" --> vercel
  vercel -- "proxies /api/*" --> render
  render -- "SQL + vector search" --> neon
  render -- "streamed answers" --> gemini
  github -- "auto-deploy on push" --> vercel
  github -- "auto-deploy on push" --> render
  github --> actions
```

The browser only ever talks to the Vercel domain. `frontend/vercel.json` rewrites
`/api/*` to the Render service, so the auth cookie is first-party and a plain
`SameSite=Lax` httpOnly cookie works without any cross-site cookie settings.
The backend keeps no state of its own (uploaded files are stored as extracted
text in Postgres), so restarts and redeploys don't lose anything.

### What happens when a student asks the tutor a question

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as Express API
  participant D as Postgres + pgvector
  participant L as Gemini

  B->>A: POST /api/ai/tutor/ask/stream {courseId, message}
  A->>A: check JWT cookie, role = STUDENT, validate body (zod)
  A->>D: is the student enrolled in this course?
  A->>D: load or create the conversation, last 6 messages
  A->>D: save the question
  A->>A: embed the question
  A->>D: top 5 chunks by cosine distance, this course only
  A->>L: system prompt with the chunks + history + question
  loop while the model writes
    L-->>A: text
    A-->>B: SSE data: {type: "chunk"}
  end
  A->>D: save the answer with its sources
  A-->>B: SSE data: {type: "done", sources}
```

If the first model is overloaded, out of quota, or hasn't started answering
within 20 s, the backend moves on to the next model in
`GEMINI_FALLBACK_MODELS` and skips the failed one for 5 minutes. If an answer
stops arriving halfway, the browser gives up after 45 s without new text,
keeps the part that did arrive, and lets the student ask again.

## The RAG pipeline

Code is in [`backend/src/services/ai`](backend/src/services/ai). Roughly:

1. **Ingestion** – lesson text and uploaded documents become `Document` rows.
   Editing a lesson re-ingests it.
2. **Chunking** – text is cleaned and split into ~220-word overlapping windows.
3. **Embedding** – each chunk is embedded and stored as a `vector(1536)` column
   with an HNSW index.
4. **Retrieval** – the question is embedded and matched by cosine distance,
   **scoped to the current course only**. There's a test that asks a Kubernetes
   question against a watercolour-painting course and checks it gets nothing back.
5. **Generation** – the retrieved chunks go into the system prompt as the
   preferred source: ground the answer in them, and be explicit about the
   boundary where it isn't. It doesn't just refuse a question outside the
   course, though — a real tutor answers those too, from general knowledge,
   and says plainly when it's doing that instead of quoting the lesson. The
   answer streams back over Server-Sent Events.

If no `OPENAI_API_KEY` is set, embeddings fall back to a deterministic
hashing-trick vector — it's lexical not semantic, but the whole
ingest → embed → retrieve path still runs for real. If no LLM key is set, the
tutor still retrieves and shows sources, and tells you generation isn't
configured rather than faking an answer.

## Data model

16 Prisma models in [`backend/prisma/schema.prisma`](backend/prisma/schema.prisma).
Deleting a user or a course cascades to everything that belongs to it; the
optional links (the course on a conversation or activity event, the lesson on
a document) are set to null instead.

```mermaid
erDiagram
  User ||--o{ Course : "teaches"
  User ||--o{ Enrollment : "enrolls"
  Course ||--o{ Enrollment : "has"
  Course ||--o{ Module : "contains"
  Module ||--o{ Lesson : "contains"
  Enrollment ||--o{ LessonProgress : "rolls up"
  User ||--o{ LessonProgress : "tracks"
  Lesson ||--o{ LessonProgress : "tracked in"
  Lesson ||--o{ Quiz : "has"
  Quiz ||--o{ Question : "has"
  Quiz ||--o{ QuizAttempt : "has"
  User ||--o{ QuizAttempt : "takes"
  QuizAttempt ||--o{ QuizAnswer : "records"
  Question ||--o{ QuizAnswer : "answered in"
  Course ||--o{ Document : "has"
  Lesson |o--o{ Document : "source of"
  Document ||--o{ DocumentChunk : "split into"
  User ||--o{ AIConversation : "has"
  Course |o--o{ AIConversation : "about"
  AIConversation ||--o{ AIMessage : "has"
  User ||--o{ StudyResource : "owns"
  Course ||--o{ StudyResource : "for"
  User ||--o{ ActivityEvent : "logs"
  Course |o--o{ ActivityEvent : "about"
```

A student can enroll in a course only once and has one progress row per
lesson (unique indexes on `userId + courseId` and `userId + lessonId`), which
is also what keeps double clicks and parallel requests from creating
duplicates. `DocumentChunk.embedding` is the `vector(1536)` column with the
HNSW index.

## API

56 endpoints, all under `/api`. Every route except the public ones reads the
JWT from the httpOnly cookie; "student" and "instructor" mean the route also
checks the role. Bodies and params are validated with zod, and errors come
back as `{ "error": "..." }` with the matching status code.

Rate limits: 600 requests per 15 min per IP across the API, 30 per 15 min on
login and register, and 20 per minute on the AI routes.

<details>
<summary>Full endpoint list</summary>

| Method | Path | Access |
|---|---|---|
| GET | `/api/health` | public |
| **Auth** | | |
| POST | `/api/auth/register` | public |
| POST | `/api/auth/login` | public |
| POST | `/api/auth/logout` | public |
| GET | `/api/auth/me` | signed in |
| **Users** | | |
| PATCH | `/api/users/me` | signed in |
| POST | `/api/users/me/password` | signed in |
| **Courses** | | |
| GET | `/api/courses` | public (shows enrollment if signed in) |
| GET | `/api/courses/categories` | public |
| GET | `/api/courses/:slug` | public (shows enrollment if signed in) |
| GET | `/api/courses/instructor/mine` | instructor |
| GET | `/api/courses/instructor/:id/full` | instructor |
| POST | `/api/courses` | instructor |
| PATCH | `/api/courses/:id` | instructor |
| DELETE | `/api/courses/:id` | instructor |
| POST | `/api/courses/:id/modules` | instructor |
| POST | `/api/courses/:id/modules/reorder` | instructor |
| PATCH | `/api/courses/modules/:moduleId` | instructor |
| DELETE | `/api/courses/modules/:moduleId` | instructor |
| **Lessons** | | |
| GET | `/api/lessons/:id` | signed in |
| POST | `/api/lessons/modules/:moduleId/lessons` | instructor |
| POST | `/api/lessons/modules/:moduleId/lessons/reorder` | instructor |
| PATCH | `/api/lessons/:id` | instructor |
| DELETE | `/api/lessons/:id` | instructor |
| **Enrollments and progress** | | |
| POST | `/api/enrollments` | student |
| GET | `/api/enrollments/mine` | signed in |
| GET | `/api/enrollments/:courseId/resume` | signed in |
| GET | `/api/enrollments/:courseId/progress` | signed in |
| GET | `/api/enrollments/:courseId/lesson-progress` | signed in |
| POST | `/api/progress` | student |
| **Quizzes** | | |
| GET | `/api/quizzes/:id` | signed in |
| GET | `/api/quizzes/:id/history` | signed in |
| POST | `/api/quizzes/:id/attempts` | student |
| POST | `/api/quizzes/attempts/:attemptId/submit` | student |
| GET | `/api/quizzes/attempts/:attemptId` | signed in |
| GET | `/api/quizzes/:id/edit` | instructor |
| POST | `/api/quizzes/lessons/:lessonId` | instructor |
| POST | `/api/quizzes/lessons/:lessonId/generate` | instructor |
| PATCH | `/api/quizzes/:id` | instructor |
| DELETE | `/api/quizzes/:id` | instructor |
| POST | `/api/quizzes/:id/questions` | instructor |
| PATCH | `/api/quizzes/questions/:questionId` | instructor |
| DELETE | `/api/quizzes/questions/:questionId` | instructor |
| **Documents (RAG sources)** | | |
| GET | `/api/documents/course/:courseId` | instructor |
| POST | `/api/documents/course/:courseId` | instructor (multipart upload) |
| DELETE | `/api/documents/:id` | instructor |
| **AI** | | |
| GET | `/api/ai/status` | signed in |
| POST | `/api/ai/tutor/ask` | student |
| POST | `/api/ai/tutor/ask/stream` | student (Server-Sent Events) |
| GET | `/api/ai/tutor/conversations` | signed in |
| GET | `/api/ai/tutor/conversations/:id` | signed in |
| POST | `/api/ai/resources/generate` | student |
| GET | `/api/ai/resources` | signed in |
| **Analytics** | | |
| GET | `/api/analytics/student` | student |
| GET | `/api/analytics/instructor` | instructor |
| GET | `/api/analytics/instructor/courses/:courseId` | instructor |

</details>

Instructors can only change their own courses, and students only see lessons,
quizzes and tutor answers for courses they're enrolled in. Both are checked
on the server for every request, and both have tests.

## Running locally

You need Node 20+ and Postgres with `pgvector` (or just use Docker).

```bash
git clone https://github.com/PrinceTomar1/skillforge
cd skillforge

# backend
cd backend
npm install
cp .env.example .env          # set DATABASE_URL and a JWT_SECRET
createdb skillforge
psql -d skillforge -c "CREATE EXTENSION IF NOT EXISTS vector;"
npx prisma migrate deploy
npm run seed
npm run dev                    # :4000

# frontend (second terminal)
cd ../frontend
npm install
npm run dev                    # :5173
```

Then open http://localhost:5173.

To use the real AI Tutor, set `AI_PROVIDER=gemini` and `GEMINI_API_KEY=...`
(free key from https://aistudio.google.com/apikey) in `backend/.env`. I used
Gemini for this. `AI_PROVIDER=anthropic` + `ANTHROPIC_API_KEY` also works.
If the Gemini model is overloaded or out of quota, the backend automatically
retries on a fallback model (`GEMINI_FALLBACK_MODELS`, see `.env.example`).

### Environment variables

All of them live in `backend/.env` (see [`backend/.env.example`](backend/.env.example)).
Only the first two are required.

| Variable | Default | What it's for |
|---|---|---|
| `DATABASE_URL` | — | Postgres connection string (needs the `vector` extension) |
| `JWT_SECRET` | — | signs the login cookie; use a long random string |
| `PORT` | `4000` | API port |
| `NODE_ENV` | `development` | `production` turns on secure cookies and proxy trust |
| `CORS_ORIGIN` | `http://localhost:5173` | the one origin allowed to call the API |
| `JWT_EXPIRES_IN` | `7d` | session length |
| `COOKIE_NAME` | `skillforge_token` | name of the auth cookie |
| `TRUST_PROXY` | `2` in production, else `0` | proxy hops in front of the API (Vercel + Render), so rate limits see the real client IP |
| `AI_PROVIDER` | `anthropic` | `gemini`, `anthropic` or `none` |
| `GEMINI_API_KEY` | — | needed for `gemini` |
| `GEMINI_MODEL` | `gemini-3.6-flash` | first model to try |
| `GEMINI_FALLBACK_MODELS` | built-in list | models to try next, comma separated; empty disables fallback |
| `ANTHROPIC_API_KEY` | — | needed for `anthropic` |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-6` | model for `anthropic` |
| `EMBEDDING_PROVIDER` | `local` | `openai` or `local` (hashing, no key needed) |
| `OPENAI_API_KEY` | — | needed for `openai` embeddings |
| `EMBEDDING_MODEL` | `text-embedding-3-small` | OpenAI embedding model |
| `EMBEDDING_DIMENSIONS` | `1536` | must match the `vector(1536)` column |
| `MAX_UPLOAD_MB` | `10` | largest document an instructor can upload |

### Docker

```bash
docker compose up --build
```

Starts Postgres, runs migrations + seed, and brings up both apps. Pass AI keys
through a root `.env` file or the shell.

## Tests

```bash
# backend – needs a test DB
createdb skillforge_test && psql -d skillforge_test -c "CREATE EXTENSION IF NOT EXISTS vector;"
cp .env.example .env.test      # point DATABASE_URL at skillforge_test
DATABASE_URL=...skillforge_test npx prisma migrate deploy
npm test                       # 78 tests

# frontend
cd ../frontend && npm test     # 24 tests

# end to end: needs the backend and frontend dev servers running
npx playwright install chromium
npm run test:e2e
```

Covers auth, course ownership checks, quiz scoring, RAG course-scoping, the
streaming endpoint, the no-key fallback, the demo-account lock, malformed and
oversized request bodies, and enrolling or completing a lesson from several
requests at once. The Playwright test signs up a new student, enrolls,
completes a lesson, takes a quiz, reloads and checks all of it is still there.

All of this — typecheck, lint, unit and integration tests, build, and the
Playwright test against a fresh database — runs on every push via
GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)),
against a real Postgres+pgvector service container, not just locally before I
remember to check.

## Deployment

Everything runs on free plans, and pushing to `master` redeploys both halves.

- **Frontend:** Vercel. It builds `frontend/` and serves it as static files.
  Hashed files under `/assets` are cached for a year; `index.html` is always
  revalidated, so a deploy shows up on the next page load.
- **Backend:** a Render free web service built from `backend/Dockerfile`
  (config in [`render.yaml`](render.yaml)). On start it runs
  `prisma migrate deploy` and then the server. Render waits for
  `/api/health` to answer before switching traffic, so a broken build never
  replaces the running one. Free services sleep after 15 min without
  traffic; the first request after that took about 25 s when I measured it.
- **Database:** Neon's free Postgres, with `pgvector`. All data lives here,
  so it survives backend restarts and redeploys.
- **Uptime check:** [`.github/workflows/uptime.yml`](.github/workflows/uptime.yml)
  checks the API, the frontend and the course catalog every 6 hours and fails
  loudly if any of them is down. It doesn't try to keep the service awake:
  Render's 750 free hours a month are shared by every free service in the
  account. GitHub pauses scheduled workflows in public repos after 60 days
  without activity, so it may need re-enabling from the Actions tab.
- **Backups:** [`backend/scripts/backup-db.sh`](backend/scripts/backup-db.sh)
  takes a `pg_dump` of whatever `DATABASE_URL` points at; the restore command
  is in the script's header. Dumps contain users' emails and password hashes,
  so `*.dump` is gitignored and they shouldn't be uploaded anywhere public.
  Neon's free plan also keeps a short restore window of its own
  ([plans](https://neon.com/docs/introduction/plans)).

## Performance

Numbers I measured while tuning it, not estimates:

- **Page loads.** The pages are lazy-loaded and the chart library only loads
  on the two chart pages. On local production builds with Chrome throttled to
  Slow 4G (median of 5 runs), the landing page's content appeared at about
  0.95 s instead of 1.57 s, and the catalog at 1.35 s instead of 1.79 s. The
  JavaScript loaded before the first page shows dropped from 805 KB to
  about 340 KB. The other pages are fetched in the background once the first
  one has settled, so clicking around afterwards is still instant.
- **Dashboard queries.** The student dashboard went from 32 database queries
  to 15 and course analytics from 18 to 11. With 20 concurrent connections
  against a local build, the student dashboard's median response went from
  34 ms to 14 ms.
- **Videos.** Lessons show the YouTube thumbnail and only load the player
  when you press play.

From India, every API call on the live site takes 0.6–0.9 s because it goes
through Vercel to a server and database in Oregon. Moving those closer would
help more than anything in the code.

## Notes / things I'd still do

- The local embedding fallback is lexical, not semantic — fine for a demo, not
  for a real product. Would swap in a small local sentence-embedding model.
  You can see it in the tutor's sources: a question about React hooks also
  pulls in chunks from an API-design lesson because they share words.
- The tutor uses `gemini-3.6-flash` by default. When I timed it directly it
  usually took 28–53 s to start answering (about 15 s once on the live site),
  so it often runs into the 20 s limit above and the answer comes from a
  fallback model after that wait. The flash-lite models started in under 3 s.
  Making one of them the default is a single env var (`GEMINI_MODEL`).
- Progress/dashboard updates happen on refetch after an action, not via
  websockets. The AI Tutor is the only thing that streams.
- Free-tier Gemini keys have a low daily request cap. When it's hit the app
  detects the 429 and says so instead of erroring weirdly — retrieval keeps
  working.
- Quizzes are multiple-choice only.
- Uploaded files are stored as extracted text, not the original PDF.
- There's no way to delete a tutor conversation yet.

## Structure

```
backend/
  prisma/        schema, migrations, seed data + lesson content
  scripts/       database backup
  src/
    routes/      one file per resource
    services/    ai/ (chunking, embeddings, retrieval, tutor, generation) + the rest
    middleware/   auth, validation, errors
  tests/         Vitest + Supertest, against a real Postgres
frontend/
  e2e/           Playwright student journey
  src/
    pages/       student/ and instructor/ routes
    components/   ui primitives, layout
    context/     AuthContext
    lib/api.ts   typed axios client
docs/screenshots/
```
