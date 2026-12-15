import type { Agent } from "@pla/core/agent";
import { createConversationStore, createRateLimitStore } from "@pla/db";
import { ChatEventSchema, ConversationListSchema, ConversationSchema } from "@pla/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, hasDatabase, type TestDatabase } from "../../../packages/db/test/test-database";
import { createApp } from "../src/app";
import { createChatService } from "../src/services/chat";
import { createConversationService } from "../src/services/conversations";
import { createRateLimiter } from "../src/services/rate-limit";

const unusedSearch = () => Promise.reject(new Error("not used in this test"));

const ALICE = "a".repeat(40);
const BOB = "b".repeat(40);

/** The whole way from the HTTP request to PostgreSQL; only the agent is replaced. */
describe.skipIf(!hasDatabase)("conversations over HTTP", () => {
  let test: TestDatabase;
  let app: ReturnType<typeof createApp>;
  const seen: string[][] = [];
  const agent: Agent = {
    version: "test",
    async *run(turns) {
      seen.push(turns.map((t) => t.content));
      const usage = {
        model: "fake",
        inputTokens: 1,
        cachedInputTokens: 0,
        outputTokens: 1,
        reasoningTokens: 0,
        estimatedCostUsd: 0,
        latencyMs: 1,
        attempts: 1,
      };
      yield { type: "step", step: { name: "understand" } };
      yield { type: "answer", answer: { kind: "notice", text: `答${turns.length}` }, usage, evidenceIds: [] };
    },
  };

  beforeAll(async () => {
    test = await createTestDatabase();
    const store = createConversationStore(test.db);
    app = createApp({
      probes: { db: async () => true },
      corsOrigins: ["http://localhost:3010"],
      version: "0.0.0-test",
      chat: createChatService(agent, store),
      conversations: createConversationService(store, 90),
      laws: { search: unusedSearch },
      rateLimiter: createRateLimiter(createRateLimitStore(test.db), { ipPerHour: 100, ipPerDay: 100, dailyTotal: 100 }),
    });
  });
  afterAll(() => test.drop());
  beforeEach(() => void vi.spyOn(console, "log").mockImplementation(() => {}));

  const call = (token: string, path: string, init: RequestInit = {}) =>
    app.request(`/api/v1${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  async function ask(token: string, body: object) {
    const raw = await (await call(token, "/chat", { method: "POST", body: JSON.stringify(body) })).text();
    return raw
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => ChatEventSchema.parse(JSON.parse(l.slice(6))));
  }
  async function start(token: string, content: string): Promise<string> {
    const [first] = await ask(token, { content });
    if (first?.type !== "start") throw new Error("expected a start event");
    return first.conversationId;
  }

  it("saves a conversation, continues it and reads it back", async () => {
    const id = await start(ALICE, "对方不退定金怎么办？");
    await ask(ALICE, { conversationId: id, content: "合同是去年签的" });
    expect(seen.at(-1)).toEqual(["对方不退定金怎么办？", "答1", "合同是去年签的"]);

    const res = await call(ALICE, `/conversations/${id}`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const conversation = ConversationSchema.parse(await res.json());
    expect(conversation.turns.map((t) => [t.question, t.answer])).toEqual([
      ["对方不退定金怎么办？", { kind: "notice", text: "答1" }],
      ["合同是去年签的", { kind: "notice", text: "答3" }],
    ]);

    const list = ConversationListSchema.parse(await (await call(ALICE, "/conversations")).json());
    expect(list).toMatchObject({ conversations: [{ id, title: "对方不退定金怎么办？" }], retentionDays: 90 });
  });

  it("hides a conversation from everybody else", async () => {
    const id = await start(ALICE, "私事");
    const before = seen.length;
    expect((await call(BOB, `/conversations/${id}`)).status).toBe(404);
    expect((await call(BOB, `/conversations/${id}`, { method: "DELETE" })).status).toBe(404);
    expect(await ask(BOB, { conversationId: id, content: "他说了什么？" })).toMatchObject([{ error: { code: "not_found" } }]);
    expect(await ask(BOB, { conversationId: id, retry: true })).toMatchObject([{ error: { code: "not_found" } }]);
    expect(await (await call(BOB, "/conversations")).json()).toMatchObject({ conversations: [] });
    expect(seen).toHaveLength(before);
    expect((await call(ALICE, `/conversations/${id}`)).status).toBe(200);
  });

  it("deletes a conversation for good", async () => {
    const id = await start(BOB, "要删除的内容");
    expect((await call(BOB, `/conversations/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await call(BOB, `/conversations/${id}`)).status).toBe(404);
    expect((await call(BOB, `/conversations/${id}`, { method: "DELETE" })).status).toBe(404);
    const { rows } = await test.pool.query("SELECT 1 FROM conversation_turns WHERE question = '要删除的内容'");
    expect(rows).toEqual([]);
  });

  it("stops a burst of questions with the limits stored in the database", async () => {
    // A clock of its own keeps these counters apart from the other tests in this file.
    const hour = new Date("2030-01-01T00:00:00Z");
    const limited = createApp({
      probes: { db: async () => true },
      corsOrigins: [],
      version: "0.0.0-test",
      chat: createChatService(agent, createConversationStore(test.db)),
      conversations: createConversationService(createConversationStore(test.db), 90),
      laws: { search: unusedSearch },
      rateLimiter: createRateLimiter(createRateLimitStore(test.db), { ipPerHour: 2, ipPerDay: 100, dailyTotal: 100 }, () =>
        hour.getTime(),
      ),
    });
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      const res = await limited.request("/api/v1/chat", {
        method: "POST",
        headers: { Authorization: `Bearer ${BOB}`, "Content-Type": "application/json" },
        body: JSON.stringify({ content: `连发${i}` }),
      });
      await res.text();
      statuses.push(res.status);
    }
    expect(statuses).toEqual([200, 200, 429]);
    const { rows } = await test.pool.query("SELECT key, count FROM rate_limit_counters WHERE window_start = $1", [hour]);
    expect(rows).toEqual([{ key: "address:unknown:hour", count: 2 }]);
  });

  it("answers 404 for a malformed id and 401 without a token", async () => {
    expect((await call(ALICE, "/conversations/1%27%20OR%201=1")).status).toBe(404);
    expect((await app.request("/api/v1/conversations")).status).toBe(401);
  });

  it("lets the browser send the token and delete from another origin", async () => {
    const res = await app.request("/api/v1/conversations/x", {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:3010",
        "Access-Control-Request-Method": "DELETE",
        "Access-Control-Request-Headers": "authorization",
      },
    });
    expect(res.headers.get("access-control-allow-methods")).toContain("DELETE");
    expect(res.headers.get("access-control-allow-headers")).toContain("authorization");
  });
});
