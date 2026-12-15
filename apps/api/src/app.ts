import { Hono } from "hono";
import { cors } from "hono/cors";
import { chatRoutes, type ChatRoutesOptions } from "./routes/chat";
import { conversationRoutes } from "./routes/conversations";
import { healthRoutes } from "./routes/health";
import { lawRoutes } from "./routes/laws";
import type { ChatService } from "./services/chat";
import type { ConversationService } from "./services/conversations";
import type { LawService } from "./services/laws";
import type { RateLimiter } from "./services/rate-limit";
import { describeError } from "./services/log";
import type { ReadinessProbes } from "./services/readiness";

export interface AppDeps {
  probes: ReadinessProbes;
  corsOrigins: string[];
  version: string;
  chat: ChatService;
  conversations: ConversationService;
  laws: LawService;
  rateLimiter: RateLimiter;
  chatOptions?: ChatRoutesOptions;
}

/**
 * Builds the HTTP app from injected dependencies. Kept free of process-level side effects
 * (no env reads, no DB connections) so tests can create it with fakes.
 */
export function createApp(deps: AppDeps): Hono {
  const app = new Hono();

  app.use("*", cors({ origin: deps.corsOrigins, credentials: false }));

  app.route("/", healthRoutes(deps.probes, deps.version));
  app.route("/api/v1", chatRoutes(deps.chat, deps.rateLimiter, deps.chatOptions));
  app.route("/api/v1/conversations", conversationRoutes(deps.conversations));
  app.route("/api/v1/laws", lawRoutes(deps.laws, deps.chatOptions?.clientIpHeader));

  app.notFound((c) => c.json({ error: { code: "not_found", message: "Route not found" } }, 404));
  app.onError((err, c) => {
    console.error("[api] unhandled error:", describeError(err));
    return c.json({ error: { code: "internal_error", message: "Internal server error" } }, 500);
  });

  return app;
}
