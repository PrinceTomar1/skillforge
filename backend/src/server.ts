import { createApp } from "./app";
import { env, aiIsConfigured, embeddingsUseRealProvider } from "./config/env";

const app = createApp();

// Log a stray rejected promise instead of letting it end the process: a free
// single-instance host takes the whole API down until it restarts the server.
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});

app.listen(env.port, () => {
  console.log(`SkillForge API listening on http://localhost:${env.port}`);
  console.log(`  AI Tutor / generation provider: ${aiIsConfigured ? `${env.aiProvider} (configured)` : "NOT CONFIGURED — set AI_PROVIDER + the matching API key in backend/.env"}`);
  console.log(`  Embedding provider: ${embeddingsUseRealProvider ? "openai (real semantic embeddings)" : "local hashing fallback (no OPENAI_API_KEY set)"}`);
});
