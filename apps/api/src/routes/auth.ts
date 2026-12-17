import { AccountDeletionSchema, CredentialsSchema, LoginSchema, PasswordChangeSchema, type SessionInfo } from "@pla/shared";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AuthResult, AuthService, LoggedIn } from "../services/auth";
import { clientAddress } from "./client-address";
import {
  clearSessionCookie,
  errorBody,
  readBody,
  writeSessionCookie,
  type OwnerEnv,
  type SessionCookie,
} from "./owner";

// 这里的错误信息直接展示给用户，所以不带字段名。
const FOR_USERS = { withPath: false };

/** 账号相关接口：注册、登录、查询登录状态、退出、修改密码、注销账号。 */
export function authRoutes(auth: AuthService, cookie: SessionCookie, clientIpHeader?: string): Hono<OwnerEnv> {
  const app = new Hono<OwnerEnv>();
  app.use("*", bodyLimit({ maxSize: 4 * 1024, onError: (c) => c.json(errorBody("invalid_request", "Request body is too large"), 413) }));
  // 响应与具体用户有关，禁止缓存。
  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  const address = (c: Context) => clientAddress(c, clientIpHeader);
  // 把服务层的失败结果转换为 HTTP 响应。
  const failed = (c: Context, result: Extract<AuthResult<unknown>, { ok: false }>) => {
    if (result.retryAfterSeconds) c.header("Retry-After", String(result.retryAfterSeconds));
    return c.json({ error: result.error }, result.status);
  };
  // 登录成功：写入 cookie 并返回账号信息。令牌只放在 cookie 中，不放在响应体里。
  const loggedIn = (c: Context<OwnerEnv>, { token, expiresAt, account, claimedConversations }: LoggedIn, status: 200 | 201) => {
    writeSessionCookie(c, cookie, token, expiresAt);
    return c.json({ account, claimedConversations }, status);
  };
  /** 以另一个账号登录时，先结束当前会话。如果当前没有登录，就把访客的对话转移过去。 */
  async function handOver(c: Context<OwnerEnv>): Promise<string | undefined> {
    const current = c.get("session");
    if (!current) return c.get("owner");
    await auth.logout(current);
    return undefined;
  }

  app.post("/register", async (c) => {
    const body = await readBody(c, CredentialsSchema, FOR_USERS);
    if (!body.ok) return body.response;
    const result = await auth.register(body.data.username, body.data.password, address(c), await handOver(c));
    return result.ok ? loggedIn(c, result.value, 201) : failed(c, result);
  });

  app.post("/login", async (c) => {
    const body = await readBody(c, LoginSchema, FOR_USERS);
    if (!body.ok) return body.response;
    const result = await auth.login(body.data.username, body.data.password, address(c), await handOver(c));
    return result.ok ? loggedIn(c, result.value, 200) : failed(c, result);
  });

  app.get("/me", (c) => {
    const session = c.get("session");
    return c.json({ account: session ? { username: session.username } : null } satisfies SessionInfo);
  });

  app.post("/logout", async (c) => {
    const session = c.get("session");
    if (session) await auth.logout(session);
    clearSessionCookie(c, cookie);
    return c.body(null, 204);
  });

  const notLoggedIn = errorBody("unauthorized", "请先登录。");

  app.post("/password", async (c) => {
    const session = c.get("session");
    if (!session) return c.json(notLoggedIn, 401);
    const body = await readBody(c, PasswordChangeSchema, FOR_USERS);
    if (!body.ok) return body.response;
    const result = await auth.changePassword(session, body.data.currentPassword, body.data.newPassword, address(c));
    return result.ok ? c.body(null, 204) : failed(c, result);
  });

  app.delete("/account", async (c) => {
    const session = c.get("session");
    if (!session) return c.json(notLoggedIn, 401);
    const body = await readBody(c, AccountDeletionSchema, FOR_USERS);
    if (!body.ok) return body.response;
    const result = await auth.deleteAccount(session, body.data.password, address(c));
    if (!result.ok) return failed(c, result);
    clearSessionCookie(c, cookie);
    return c.body(null, 204);
  });

  return app;
}
