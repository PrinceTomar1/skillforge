-- Databases seeded before commit 152282f still show placeholder MDN sample
-- clips (flower.mp4 / friday.mp4) on every sample lesson, instead of the
-- topic videos prisma/seed.ts now uses. Point those lessons at the seed's
-- videos. Only sample-course lessons that still have a placeholder clip are
-- touched, so databases that already have the right videos (or lessons an
-- instructor set themselves) are left alone.
UPDATE "Lesson" AS l
SET "videoUrl" = v.url
FROM (VALUES
  ('Authentication & Authorization', 'https://www.youtube.com/watch?v=UBUNrFtufWo'),
  ('Building a RAG Pipeline', 'https://www.youtube.com/watch?v=T-D1OfcDW1M'),
  ('Building CI/CD Pipelines', 'https://www.youtube.com/watch?v=scEDHsr3APg'),
  ('Components, Props, and JSX', 'https://www.youtube.com/watch?v=Tn6-PIqc4UM'),
  ('Compute, Storage, and Networking on AWS', 'https://www.youtube.com/watch?v=JIbIYCM48to'),
  ('Docker and Container Orchestration', 'https://www.youtube.com/watch?v=pg19Z8LL06w'),
  ('Embeddings and Vector Search', 'https://www.youtube.com/watch?v=ySus5ZS0b94'),
  ('Infrastructure as Code with Terraform', 'https://www.youtube.com/watch?v=SLB_c_ayRMo'),
  ('Introduction to Neural Networks', 'https://www.youtube.com/watch?v=aircAruvnKk'),
  ('Linear Regression and Model Evaluation', 'https://www.youtube.com/watch?v=7ArmBVF2dCs'),
  ('Prompting and In-Context Learning', 'https://www.youtube.com/watch?v=_ZvnD73m40o'),
  ('RESTful API Design', 'https://www.youtube.com/watch?v=7YcW25PHnAA'),
  ('State Management with Hooks', 'https://www.youtube.com/watch?v=TNhaISOUy6Q'),
  ('Supervised vs Unsupervised Learning', 'https://www.youtube.com/watch?v=Gv9_4yMHFhI'),
  ('Training, Overfitting, and Regularization', 'https://www.youtube.com/watch?v=EuBBz3bI-aA'),
  ('Transformers and Attention', 'https://www.youtube.com/watch?v=eMlx5fFNoYc')
) AS v(title, url), "Module" AS m, "Course" AS c
WHERE l.title = v.title
  AND l."moduleId" = m.id
  AND m."courseId" = c.id
  AND c."isSample" = true
  AND l."videoUrl" IN (
    'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
    'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/friday.mp4'
  );
