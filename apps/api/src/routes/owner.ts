import type { ApiError } from "@pla/shared";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { z } from "zod";
import type { AuthService, Session } from "../services/auth";
import { ownerFrom } from "../services/conversations";

export type OwnerEnv = {
  Variables: {
    /** Whose conversations may be touched: the account if logged in, otherwise the visitor token's hash. */
    owner: string;
    /** Only set when logged in. */
    session: Session | undefined;
  };
};

export function errorBody(code: ApiError["code"], message: string): { error: ApiError } {
  return { error: { code, message } };
}

export interface SessionCookie {
  /**
   * Off only for plain-HTTP setups that are not localhost. With it on, the `__Host-` prefix makes the browser
   * refuse the cookie unless it is Secure, for this host only and for every path, so a sibling subdomain
   * cannot plant its own session cookie.
   */
  secure: boolean;
  days: number;
}

export const cookieName = ({ secure }: SessionCookie) => (secure ? "__Host-pla_session" : "pla_session");

export function writeSessionCookie(c: Context, cookie: SessionCookie, token: string, expires: Date): void {
  setCookie(c, cookieName(cookie), token, {
    // Scripts cannot read it, so an XSS bug cannot steal the session (it can still act while the page is open).
    httpOnly: true,
    secure: cookie.secure,
    // Not sent with requests started by other sites, which stops most cross-site request forgery.
    sameSite: "Lax",
    path: "/",
    expires,
  });
}

export function clearSessionCookie(c: Context, cookie: SessionCookie): void {
  deleteCookie(c, cookieName(cookie), { path: "/", secure: cookie.secure });
}

/** Works out who is asking: a session cookie first, then a visitor token. Rejects nothing. */
export function identify(auth: AuthService | undefined, cookie: SessionCookie) {
  return createMiddleware<OwnerEnv>(async (c, next) => {
    const token = auth ? getCookie(c, cookieName(cookie)) : undefined;
    if (auth && token) {
      const session = await auth.session(token);
      if (session) {
        c.set("session", session);
        c.set("owner", session.owner);
        if (session.renewedUntil) writeSessionCookie(c, cookie, token, session.renewedUntil);
      } else {
        // Expired, logged out elsewhere, or the account was deleted.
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

/** Rejects requests that are neither logged in nor carry a visitor token. */
export const requireOwner = createMiddleware<OwnerEnv>(async (c, next) => {
  if (!c.get("owner")) {
    return c.json(errorBody("unauthorized", "A visitor token of at least 32 characters is required"), 401);
  }
  await next();
});

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Cookies are sent automatically, so a page of another origin could make the browser send a logged-in request.
 * SameSite=Lax stops other sites, but not other subdomains of the same site. Browsers always send `Origin`
 * with such requests, so a request from an origin that is not allowed is turned away. Requests without it
 * come from programs, which have no cookies of the user.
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
 * Parses a JSON body, answering 400 with the first problem. `withPath` puts the field name in front, for
 * developers; forms whose schemas carry messages for users leave it off.
 */
export async function readBody<S extends z.ZodType>(
  c: Context,
  schema: S,
  { withPath = true } = {},
): Promise<{ ok: true; data: z.output<S> } | { ok: false; response: Response }> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (parsed.success) return { ok: true, data: parsed.data };
  const issue = parsed.error.issues[0];
  const path = issue?.path.join(".");
  const message = !issue ? "Invalid body" : withPath && path ? `${path}: ${issue.message}` : issue.message;
  return { ok: false, response: c.json(errorBody("invalid_request", message), 400) };
}
