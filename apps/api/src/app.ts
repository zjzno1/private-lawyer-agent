import type { ModelInfo } from "@pla/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { authRoutes } from "./routes/auth";
import { chatRoutes, type ChatRoutesOptions } from "./routes/chat";
import { conversationRoutes } from "./routes/conversations";
import { healthRoutes } from "./routes/health";
import { lawRoutes } from "./routes/laws";
import { checkOrigin, identify, type OwnerEnv, type SessionCookie } from "./routes/owner";
import type { AuthService } from "./services/auth";
import type { ChatService } from "./services/chat";
import type { ConversationService } from "./services/conversations";
import type { LawService } from "./services/laws";
import type { RateLimiter } from "./services/rate-limit";
import { describeError } from "./services/log";
import type { ReadinessProbes } from "./services/readiness";
import { createRunRegistry, type RunRegistry } from "./services/runs";

export interface AppDeps {
  probes: ReadinessProbes;
  corsOrigins: string[];
  version: string;
  chat: ChatService;
  /** Shown to visitors, who decide whether to send their key there. */
  model?: ModelInfo;
  conversations: ConversationService;
  laws: LawService;
  rateLimiter: RateLimiter;
  chatOptions?: ChatRoutesOptions;
  /** Without it there are no accounts, only visitor tokens. */
  auth?: { service: AuthService; cookie: SessionCookie };
  /** Created here if not given. */
  runs?: RunRegistry;
}

/**
 * Builds the HTTP app from injected dependencies. Kept free of process-level side effects
 * (no env reads, no DB connections) so tests can create it with fakes.
 */
export function createApp(deps: AppDeps): Hono<OwnerEnv> {
  const app = new Hono<OwnerEnv>();
  const cookie = deps.auth?.cookie ?? { secure: true, days: 30 };
  const runs = deps.runs ?? createRunRegistry({ graceMs: deps.chatOptions?.reconnectGraceMs });

  // Credentials: the session cookie has to travel when the web app is on another origin of the same site.
  app.use("*", cors({ origin: deps.corsOrigins, credentials: true }));
  app.use("/api/*", checkOrigin(deps.corsOrigins));
  app.use("/api/*", identify(deps.auth?.service, cookie));

  app.route("/", healthRoutes(deps.probes, deps.version));
  if (deps.model) app.get("/api/v1/model", (c) => c.json(deps.model));
  app.route("/api/v1", chatRoutes(deps.chat, deps.rateLimiter, runs, deps.chatOptions));
  app.route("/api/v1/conversations", conversationRoutes(deps.conversations));
  app.route("/api/v1/laws", lawRoutes(deps.laws, deps.chatOptions?.clientIpHeader));
  if (deps.auth) app.route("/api/v1/auth", authRoutes(deps.auth.service, cookie, deps.chatOptions?.clientIpHeader));

  app.notFound((c) => c.json({ error: { code: "not_found", message: "Route not found" } }, 404));
  app.onError((err, c) => {
    console.error("[api] unhandled error:", describeError(err));
    return c.json({ error: { code: "internal_error", message: "Internal server error" } }, 500);
  });

  return app;
}
