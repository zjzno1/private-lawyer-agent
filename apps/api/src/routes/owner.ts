import type { ApiError } from "@pla/shared";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { z } from "zod";
import type { AuthService, Session } from "../services/auth";
import { ownerFrom } from "../services/conversations";

/** 中间件写入、后续处理函数可以读取的变量。 */
export type OwnerEnv = {
  Variables: {
    /** 允许操作谁的对话：已登录时是账号，否则是访客令牌的哈希。 */
    owner: string;
    /** 只有登录后才有值。 */
    session: Session | undefined;
  };
};

/** 统一的错误响应格式。 */
export function errorBody(code: ApiError["code"], message: string): { error: ApiError } {
  return { error: { code, message } };
}

export interface SessionCookie {
  /**
   * 只有在非 localhost 的纯 HTTP 环境中才关闭。开启时使用 `__Host-` 前缀，浏览器会要求 cookie 必须是 Secure、
   * 只属于当前主机、对所有路径有效，这样同级的其他子域名就无法植入自己的会话 cookie。
   */
  secure: boolean;
  days: number;
}

export const cookieName = ({ secure }: SessionCookie) => (secure ? "__Host-pla_session" : "pla_session");

/** 写入会话 cookie。 */
export function writeSessionCookie(c: Context, cookie: SessionCookie, token: string, expires: Date): void {
  setCookie(c, cookieName(cookie), token, {
    // 脚本读不到它，所以 XSS 漏洞无法偷走会话（但页面打开期间仍然可以冒用）。
    httpOnly: true,
    secure: cookie.secure,
    // 其他网站发起的请求不会携带它，可以阻止大部分跨站请求伪造（CSRF）。
    sameSite: "Lax",
    path: "/",
    expires,
  });
}

/** 清除会话 cookie。属性必须与写入时一致，浏览器才会删除。 */
export function clearSessionCookie(c: Context, cookie: SessionCookie): void {
  deleteCookie(c, cookieName(cookie), { path: "/", secure: cookie.secure });
}

/** 识别请求者：先看会话 cookie，再看访客令牌。不会拒绝任何请求。 */
export function identify(auth: AuthService | undefined, cookie: SessionCookie) {
  return createMiddleware<OwnerEnv>(async (c, next) => {
    const token = auth ? getCookie(c, cookieName(cookie)) : undefined;
    if (auth && token) {
      const session = await auth.session(token);
      if (session) {
        c.set("session", session);
        c.set("owner", session.owner);
        // 会话被延长时，cookie 也要以新的有效期重新发送。
        if (session.renewedUntil) writeSessionCookie(c, cookie, token, session.renewedUntil);
      } else {
        // 已过期、在别处退出了登录，或者账号已被删除。
        clearSessionCookie(c, cookie);
      }
    }
    if (!c.get("session")) {
      const owner = ownerFrom(c.req.header("Authorization"));
      if (owner) c.set("owner", owner);
    }
    await next();
  });
}

/** 拒绝既没有登录、也没有访客令牌的请求。 */
export const requireOwner = createMiddleware<OwnerEnv>(async (c, next) => {
  if (!c.get("owner")) {
    return c.json(errorBody("unauthorized", "A visitor token of at least 32 characters is required"), 401);
  }
  await next();
});

// 会修改数据的请求方法。
const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * cookie 会自动发送，所以其他来源的页面可能让浏览器发出已登录的请求。SameSite=Lax 能挡住其他网站，
 * 但挡不住同一站点的其他子域名。浏览器在这类请求中一定会带上 `Origin`，所以来源不在允许范围内的请求会被拒绝。
 * 没有 Origin 的请求来自程序，程序没有用户的 cookie。
 */
export function checkOrigin(allowed: string[]) {
  return createMiddleware(async (c, next) => {
    const origin = c.req.header("Origin");
    if (UNSAFE.has(c.req.method) && origin && !allowed.includes(origin)) {
      return c.json(errorBody("forbidden", "Origin not allowed"), 403);
    }
    await next();
  });
}

/**
 * 解析 JSON 请求体，失败时返回 400 和第一个问题。`withPath` 会在前面加上字段名，方便开发者排查；
 * 如果校验规则自带给用户看的提示，就不加。
 */
export async function readBody<S extends z.ZodType>(
  c: Context,
  schema: S,
  { withPath = true } = {},
): Promise<{ ok: true; data: z.output<S> } | { ok: false; response: Response }> {
  // 请求体不是合法 JSON 时当作 undefined，由 schema 统一报错。
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  const path = issue?.path.join(".");
  const message = !issue ? "Invalid body" : withPath && path ? `${path}: ${issue.message}` : issue.message;
  return { ok: false, response: c.json(errorBody("invalid_request", message), 400) };
}
