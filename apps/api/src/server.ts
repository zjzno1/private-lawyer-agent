import { serve } from "@hono/node-server";
import { createAgent } from "@pla/core/agent";
import { loadEnv } from "@pla/core/config";
import { todayInChina } from "@pla/core/law";
import { createLLMProvider } from "@pla/core/llm";
import { createEmbedderFromEnv, createRetriever } from "@pla/core/retrieval";
import { createArticleStore, createConversationStore, createDatabase, createPool, pingDatabase } from "@pla/db";
import pkg from "../package.json" with { type: "json" };
import { createApp } from "./app";
import { createChatService } from "./services/chat";
import { createConversationService } from "./services/conversations";
import { describeError } from "./services/log";

const env = loadEnv();
const pool = createPool({ connectionString: env.DATABASE_URL });
const db = createDatabase(pool);
const conversations = createConversationStore(db);

// The API still starts without a key, so health checks and other routes keep working.
const agent = env.LLM_API_KEY
  ? createAgent({
      llm: createLLMProvider(env),
      retriever: createRetriever({
        store: createArticleStore(db),
        embedder: createEmbedderFromEnv(env),
        onDegraded: (err) => console.error("[api] embedding service failed:", err instanceof Error ? err.message : err),
      }),
      maxRevisions: env.AGENT_MAX_RETRIES,
      maxSteps: env.AGENT_MAX_STEPS,
      maxRunMs: env.AGENT_MAX_RUN_SECONDS * 1000,
      today: todayInChina,
    })
  : null;
if (!agent) console.warn("[api] LLM_API_KEY is not set; chat requests will return llm_not_configured");

const app = createApp({
  probes: { db: () => pingDatabase(pool) },
  corsOrigins: env.CORS_ORIGINS,
  version: pkg.version,
  chat: createChatService(agent, conversations),
  conversations: createConversationService(conversations, env.CONVERSATION_RETENTION_DAYS),
});

const server = serve({ fetch: app.fetch, port: env.API_PORT }, (info) => {
  console.log(`[api] listening on http://localhost:${info.port}`);
});

async function removeExpired(): Promise<void> {
  try {
    const removed = await conversations.removeExpired(env.CONVERSATION_RETENTION_DAYS);
    if (removed > 0) console.log(`[api] deleted ${removed} expired conversations`);
  } catch (err) {
    console.error("[api] could not delete expired conversations:", describeError(err));
  }
}
void removeExpired();
setInterval(() => void removeExpired(), 24 * 60 * 60 * 1000).unref();

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[api] ${signal} received, shutting down`);
  server.close();
  await pool.end();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
