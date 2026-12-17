import { serve } from "@hono/node-server";
import { createAgent, type Agent } from "@pla/core/agent";
import { loadEnv } from "@pla/core/config";
import { todayInChina } from "@pla/core/law";
import { createLLMProvider, type LLMProvider } from "@pla/core/llm";
import { createEmbedderFromEnv, createRetriever } from "@pla/core/retrieval";
import {
  createAccountStore,
  createArticleStore,
  createCheckpointer,
  createConversationStore,
  createDatabase,
  createPool,
  createRateLimitStore,
  createRunStore,
  pingDatabase,
  removeStaleCheckpoints,
} from "@pla/db";
import pkg from "../package.json" with { type: "json" };
import { createApp } from "./app";
import { createAuthService } from "./services/auth";
import { createChatService } from "./services/chat";
import { createConversationService } from "./services/conversations";
import { createLawService } from "./services/laws";
import { describeError } from "./services/log";
import { createRateLimiter } from "./services/rate-limit";

const env = loadEnv();
const pool = createPool({ connectionString: env.DATABASE_URL });
const db = createDatabase(pool);
const conversations = createConversationStore(db);
const runs = createRunStore(db);
/** Runs hold no conversation content, so they are kept longer than conversations, for trends. */
const RUN_RETENTION_DAYS = 180;
const counters = createRateLimitStore(db);
const auth = createAuthService(createAccountStore(db), conversations, counters, { sessionDays: env.SESSION_DAYS });
const rateLimiter = createRateLimiter(counters, {
  ipPerHour: env.RATE_LIMIT_IP_PER_HOUR,
  ipPerDay: env.RATE_LIMIT_IP_PER_DAY,
  dailyTotal: env.RATE_LIMIT_DAILY_TOTAL,
});

const retriever = createRetriever({
  store: createArticleStore(db),
  embedder: createEmbedderFromEnv(env),
  onDegraded: (err) => console.error("[api] embedding service failed:", err instanceof Error ? err.message : err),
});

const checkpointer = createCheckpointer(pool);
const agentWith = (llm: LLMProvider): Agent =>
  createAgent({
    llm,
    retriever,
    maxRevisions: env.AGENT_MAX_RETRIES,
    maxSteps: env.AGENT_MAX_STEPS,
    maxRunMs: env.AGENT_MAX_RUN_SECONDS * 1000,
    today: todayInChina,
    checkpointer,
  });

const serverAgent = env.LLM_API_KEY ? agentWith(createLLMProvider(env)) : null;
if (!serverAgent) console.warn("[api] LLM_API_KEY is not set; visitors have to bring their own key");

const app = createApp({
  probes: { db: () => pingDatabase(pool) },
  corsOrigins: env.CORS_ORIGINS,
  version: pkg.version,
  chat: createChatService(serverAgent, conversations, runs, (apiKey) => agentWith(createLLMProvider(env, apiKey))),
  model: { model: env.LLM_MODEL, host: new URL(env.LLM_BASE_URL).host, keyRequired: !serverAgent },
  conversations: createConversationService(conversations, env.CONVERSATION_RETENTION_DAYS),
  laws: createLawService(retriever, todayInChina),
  rateLimiter,
  chatOptions: { clientIpHeader: env.CLIENT_IP_HEADER },
  auth: { service: auth, cookie: { secure: env.AUTH_COOKIE_SECURE, days: env.SESSION_DAYS } },
});

const server = serve({ fetch: app.fetch, port: env.API_PORT }, (info) => {
  console.log(`[api] listening on http://localhost:${info.port}`);
});

async function cleanUp(): Promise<void> {
  try {
    const removed = await conversations.removeExpired(env.CONVERSATION_RETENTION_DAYS);
    if (removed > 0) console.log(`[api] deleted ${removed} expired conversations`);
    await rateLimiter.removeOld();
    const sessions = await auth.removeExpired();
    if (sessions > 0) console.log(`[api] deleted ${sessions} expired sessions`);
    const oldRuns = await runs.removeOld(new Date(Date.now() - RUN_RETENTION_DAYS * 24 * 60 * 60 * 1000));
    if (oldRuns > 0) console.log(`[api] deleted ${oldRuns} old run records`);
    const stale = await removeStaleCheckpoints(pool);
    if (stale > 0) console.log(`[api] deleted the saved steps of ${stale} finished or deleted questions`);
  } catch (err) {
    console.error("[api] clean-up failed:", describeError(err));
  }
}
void cleanUp();
setInterval(() => void cleanUp(), 24 * 60 * 60 * 1000).unref();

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
