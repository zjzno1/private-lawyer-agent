import type { Agent } from "@pla/core/agent";
import { createAccountStore, createConversationStore, createRateLimitStore, type ConversationStore } from "@pla/db";
import { ConversationListSchema, type Account, type ApiError } from "@pla/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, hasDatabase, type TestDatabase } from "../../../packages/db/test/test-database";
import { createApp } from "../src/app";
import { createAuthService, type AuthLimits } from "../src/services/auth";
import { createChatService } from "../src/services/chat";
import { createConversationService } from "../src/services/conversations";
import { createRateLimiter } from "../src/services/rate-limit";

const WEB = "http://localhost:3010";
const VISITOR = "v".repeat(40);
const FAST = { logN: 10, r: 8, p: 1 };

const agent: Agent = {
  version: "test",
  async *run() {
    const usage = { model: "fake", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0, estimatedCostUsd: 0, latencyMs: 1, attempts: 1 };
    yield { type: "answer", answer: { kind: "notice", text: "答" }, usage, evidenceIds: [] };
  },
};

/** The JSON fields these tests look at. */
interface Body {
  error: ApiError;
  account: Account | null;
  claimedConversations: number;
}
const bodyOf = async (res: Response): Promise<Body> => (await res.json()) as Body;

/** The cookie a response set, as a browser would send it back; "" if it was cleared. */
function cookieFrom(res: Response): string | undefined {
  const header = res.headers.getSetCookie().find((c) => c.includes("pla_session="));
  if (!header) return undefined;
  const pair = header.split(";")[0]!;
  return /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(header) ? "" : pair;
}

describe.skipIf(!hasDatabase)("accounts over HTTP", () => {
  let test: TestDatabase;
  let store: ConversationStore;
  let app: ReturnType<typeof createApp>;
  let clock = Date.now();

  function build(limits: AuthLimits = { perAddressPerHour: 1000, perUsernamePerHour: 1000 }) {
    const service = createAuthService(createAccountStore(test.db), store, createRateLimitStore(test.db), {
      params: FAST,
      limits,
      clock: () => clock,
    });
    return createApp({
      probes: { db: async () => true },
      corsOrigins: [WEB],
      version: "0.0.0-test",
      chat: createChatService(agent, store),
      conversations: createConversationService(store, 90),
      laws: { search: () => Promise.reject(new Error("unused")) },
      rateLimiter: createRateLimiter(createRateLimitStore(test.db), { ipPerHour: 1000, ipPerDay: 1000, dailyTotal: 1000 }),
      auth: { service, cookie: { secure: true, days: 30 } },
      chatOptions: { clientIpHeader: "x-test-ip" },
    });
  }

  beforeAll(async () => {
    test = await createTestDatabase();
    store = createConversationStore(test.db);
    app = build();
  });
  afterAll(() => test.drop());
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    clock = Date.now();
  });

  interface CallOptions {
    method?: string;
    body?: object;
    cookie?: string;
    visitor?: string;
    origin?: string;
    ip?: string;
  }
  const call = (path: string, { method = "GET", body, cookie, visitor, origin = WEB, ip = "10.0.0.1" }: CallOptions = {}, on = app) =>
    on.request(`/api/v1${path}`, {
      method,
      body: body && JSON.stringify(body),
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "x-test-ip": ip,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(visitor ? { Authorization: `Bearer ${visitor}` } : {}),
      },
    });
  const register = (username: string, password = "password-1", extra: CallOptions = {}) =>
    call("/auth/register", { method: "POST", body: { username, password }, ...extra });
  const login = (username: string, password = "password-1", extra: CallOptions = {}) =>
    call("/auth/login", { method: "POST", body: { username, password }, ...extra });
  const me = async (cookie?: string) => (await bodyOf(await call("/auth/me", { cookie }))).account;
  const ask = async (extra: CallOptions) => (await call("/chat", { method: "POST", body: { content: "问题" }, ...extra })).text();
  const titles = async (extra: CallOptions) =>
    ConversationListSchema.parse(await (await call("/conversations", extra)).json()).conversations.map((c) => c.title);

  it("registers, sets a locked-down cookie and knows who is logged in", async () => {
    const res = await register("Alice");
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ account: { username: "alice" }, claimedConversations: 0 });
    const header = res.headers.getSetCookie()[0]!;
    expect(header).toMatch(/^__Host-pla_session=[\w-]{43};/);
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/Secure/);
    expect(header).toMatch(/SameSite=Lax/);
    expect(header).toMatch(/Path=\//);
    expect(header).not.toMatch(/Domain=/i);
    expect(res.headers.get("Cache-Control")).toBe("no-store");

    expect(await me(cookieFrom(res))).toEqual({ username: "alice" });
    expect(await me()).toBeNull();
    expect(await me("__Host-pla_session=made-up")).toBeNull();
  });

  it("refuses a taken name regardless of case, and explains bad input", async () => {
    await register("bob");
    const taken = await register("BOB");
    expect(taken.status).toBe(409);
    expect((await bodyOf(taken)).error.code).toBe("conflict");

    expect((await bodyOf(await register("ab"))).error.message).toBe("用户名至少 3 个字符");
    expect((await bodyOf(await register("名字中文"))).error.message).toContain("只能包含");
    expect((await bodyOf(await register("carl", "short"))).error.message).toBe("密码至少 8 个字符");
    expect((await register("carl", "x".repeat(129))).status).toBe(400);
  });

  it("gives the same answer for an unknown name as for a wrong password", async () => {
    await register("dora");
    const wrong = await login("dora", "wrong-password");
    const unknown = await login("nobody-here", "wrong-password");
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await wrong.json()).toEqual(await unknown.json());
    expect(cookieFrom(wrong)).toBeUndefined();

    const ok = await login("DORA");
    expect(ok.status).toBe(200);
    expect(await me(cookieFrom(ok))).toEqual({ username: "dora" });
  });

  it("moves this browser's conversations into the account and keeps them from the visitor token", async () => {
    const visitor = "w".repeat(40);
    await ask({ visitor });
    expect(await titles({ visitor })).toEqual(["问题"]);

    const res = await register("erin", "password-1", { visitor });
    expect((await bodyOf(res)).claimedConversations).toBe(1);
    const cookie = cookieFrom(res)!;
    expect(await titles({ cookie, visitor })).toEqual(["问题"]);
    expect(await titles({ visitor })).toEqual([]);

    // Logged in, new questions belong to the account even though the visitor token is still sent.
    await ask({ cookie, visitor });
    expect(await titles({ cookie })).toHaveLength(2);
    expect(await titles({ visitor })).toEqual([]);
  });

  it("logs out: the cookie is cleared and the old one no longer works", async () => {
    const cookie = cookieFrom(await register("fred"))!;
    const res = await call("/auth/logout", { method: "POST", cookie });
    expect(res.status).toBe(204);
    expect(cookieFrom(res)).toBe("");
    const after = await call("/auth/me", { cookie });
    expect((await bodyOf(after)).account).toBeNull();
    // The browser is told to drop the dead cookie.
    expect(cookieFrom(after)).toBe("");
    expect((await call("/conversations", { cookie })).status).toBe(401);
  });

  it("changes the password and logs out every other browser", async () => {
    const here = cookieFrom(await register("gina"))!;
    const elsewhere = cookieFrom(await login("gina"))!;

    const wrong = await call("/auth/password", { method: "POST", cookie: here, body: { currentPassword: "nope-nope", newPassword: "password-2" } });
    expect(wrong.status).toBe(403);

    const ok = await call("/auth/password", { method: "POST", cookie: here, body: { currentPassword: "password-1", newPassword: "password-2" } });
    expect(ok.status).toBe(204);
    expect(await me(here)).toEqual({ username: "gina" });
    expect(await me(elsewhere)).toBeNull();
    expect((await login("gina", "password-1")).status).toBe(401);
    expect((await login("gina", "password-2")).status).toBe(200);

    expect((await call("/auth/password", { method: "POST", body: { currentPassword: "a", newPassword: "password-3" } })).status).toBe(401);
  });

  it("deletes the account with its conversations after checking the password", async () => {
    const cookie = cookieFrom(await register("hank"))!;
    await ask({ cookie });
    expect((await call("/auth/account", { method: "DELETE", cookie, body: { password: "wrong-one" } })).status).toBe(403);
    expect(await titles({ cookie })).toHaveLength(1);

    const res = await call("/auth/account", { method: "DELETE", cookie, body: { password: "password-1" } });
    expect(res.status).toBe(204);
    expect(cookieFrom(res)).toBe("");
    expect(await me(cookie)).toBeNull();
    expect((await login("hank")).status).toBe(401);
    const left = await test.pool.query("SELECT count(*) FROM conversations WHERE owner_hash LIKE 'user:%' AND title = '问题' AND owner_hash NOT IN (SELECT 'user:' || id FROM users)");
    expect(Number(left.rows[0].count)).toBe(0);
  });

  it("limits guessing per address and per name, without counting turned-away attempts", async () => {
    const limited = build({ perAddressPerHour: 5, perUsernamePerHour: 3 });
    await register("ivan", "password-1", { ip: "10.9.9.9" });
    const attempt = (ip: string) => call("/auth/login", { method: "POST", body: { username: "ivan", password: "guess-123" }, ip }, limited);

    // Spread over addresses, the name still runs out.
    expect((await attempt("10.1.0.1")).status).toBe(401);
    expect((await attempt("10.1.0.2")).status).toBe(401);
    expect((await attempt("10.1.0.3")).status).toBe(401);
    const blocked = await attempt("10.1.0.4");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await bodyOf(blocked)).error.message).toMatch(/尝试次数过多/);

    // One address trying many names runs out too.
    for (let i = 0; i < 5; i++) {
      expect((await call("/auth/login", { method: "POST", body: { username: `n${i}xx`, password: "guess-123" }, ip: "10.2.0.1" }, limited)).status).toBe(401);
    }
    expect((await call("/auth/login", { method: "POST", body: { username: "other", password: "guess-123" }, ip: "10.2.0.1" }, limited)).status).toBe(429);
  });

  it("turns away state changes from an origin that is not allowed", async () => {
    const res = await register("judy", "password-1", { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect((await login("judy")).status).toBe(401);
    // Programs send no Origin and are allowed; they have no user's cookie to abuse.
    const plain = await app.request("/api/v1/auth/register", {
      method: "POST",
      body: JSON.stringify({ username: "judy", password: "password-1" }),
      headers: { "Content-Type": "application/json" },
    });
    expect(plain.status).toBe(201);
  });

  it("allows credentials in CORS for the web app only", async () => {
    const preflight = await app.request("/api/v1/auth/login", {
      method: "OPTIONS",
      headers: { Origin: WEB, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
    });
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(WEB);
    expect(preflight.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    const other = await app.request("/api/v1/auth/me", { headers: { Origin: "https://evil.example" } });
    expect(other.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("extends a session that is used, at most about once a day", async () => {
    const cookie = cookieFrom(await register("kate"))!;
    expect(cookieFrom(await call("/auth/me", { cookie }))).toBeUndefined();
    clock += 2 * 86_400_000;
    const renewed = await call("/auth/me", { cookie });
    expect(cookieFrom(renewed)).toBe(cookie);
    const expires = renewed.headers.getSetCookie()[0]!.match(/Expires=([^;]+)/)![1]!;
    expect(new Date(expires).getTime()).toBeGreaterThan(Date.now() + 31 * 86_400_000);
  });

  it("ends the previous session when logging in as somebody else", async () => {
    const first = cookieFrom(await register("liam"))!;
    await register("mona");
    const second = await login("mona", "password-1", { cookie: first });
    expect(await me(cookieFrom(second))).toEqual({ username: "mona" });
    expect(await me(first)).toBeNull();
  });

  it("still serves visitors without an account", async () => {
    expect(await ask({ visitor: VISITOR })).toContain('"type":"done"');
    expect((await call("/conversations")).status).toBe(401);
  });
});
