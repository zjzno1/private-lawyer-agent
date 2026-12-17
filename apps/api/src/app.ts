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

/** 应用的全部依赖，由 server.ts 组装后传入。 */
export interface AppDeps {
  probes: ReadinessProbes;
  corsOrigins: string[];
  version: string;
  chat: ChatService;
  /** 展示给访客，由他们决定是否把密钥发到这里。 */
  model?: ModelInfo;
  conversations: ConversationService;
  laws: LawService;
  rateLimiter: RateLimiter;
  chatOptions?: ChatRoutesOptions;
  /** 不提供时没有账号功能，只有访客令牌。 */
  auth?: { service: AuthService; cookie: SessionCookie };
  /** 不提供时在这里创建。 */
  runs?: RunRegistry;
}

/** 用传入的依赖组装 HTTP 应用。这里没有进程级的副作用（不读环境变量、不连数据库），测试时可以传入假的依赖。 */
export function createApp(deps: AppDeps): Hono<OwnerEnv> {
  const app = new Hono<OwnerEnv>();
  const cookie = deps.auth?.cookie ?? { secure: true, days: 30 };
  const runs = deps.runs ?? createRunRegistry({ graceMs: deps.chatOptions?.reconnectGraceMs });

  // 允许携带凭据：网页和 API 同站但不同源时，会话 cookie 也要能够传送。
  app.use("*", cors({ origin: deps.corsOrigins, credentials: true }));
  // 先检查请求来源，再识别用户身份。中间件按注册顺序执行。
  app.use("/api/*", checkOrigin(deps.corsOrigins));
  app.use("/api/*", identify(deps.auth?.service, cookie));

  app.route("/", healthRoutes(deps.probes, deps.version));
  if (deps.model) app.get("/api/v1/model", (c) => c.json(deps.model));
  app.route("/api/v1", chatRoutes(deps.chat, deps.rateLimiter, runs, deps.chatOptions));
  app.route("/api/v1/conversations", conversationRoutes(deps.conversations));
  app.route("/api/v1/laws", lawRoutes(deps.laws, deps.chatOptions?.clientIpHeader));
  if (deps.auth) app.route("/api/v1/auth", authRoutes(deps.auth.service, cookie, deps.chatOptions?.clientIpHeader));

  // 统一的 404 和 500 响应；内部错误的细节只写进日志，不返回给客户端。
  app.notFound((c) => c.json({ error: { code: "not_found", message: "Route not found" } }, 404));
  app.onError((err, c) => {
    console.error("[api] unhandled error:", describeError(err));
    return c.json({ error: { code: "internal_error", message: "Internal server error" } }, 500);
  });

  return app;
}
