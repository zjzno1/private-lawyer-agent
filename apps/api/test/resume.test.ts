import { createAgent } from "@pla/core/agent";
import { FakeProvider, LLMError } from "@pla/core/llm";
import type { Evidence, Retriever } from "@pla/core/retrieval";
import { createCheckpointer, createConversationStore, createRateLimitStore, removeStaleCheckpoints, setupCheckpointer } from "@pla/db";
import { ChatEventSchema, type ChatEvent } from "@pla/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, hasDatabase, type TestDatabase } from "../../../packages/db/test/test-database";
import { createApp } from "../src/app";
import { createChatService } from "../src/services/chat";
import { createConversationService } from "../src/services/conversations";
import { createRateLimiter } from "../src/services/rate-limit";

const unusedSearch = () => Promise.reject(new Error("not used in this test"));

const TOKEN = "c".repeat(40);
const TEXT = "定金的数额由当事人约定；但是，不得超过主合同标的额的百分之二十。";
const EVIDENCE: Evidence = {
  id: "civil-code-2020:586",
  lawId: "civil-code",
  lawTitle: "中华人民共和国民法典",
  lawShortTitle: "民法典",
  lawType: "law",
  versionId: "civil-code-2020",
  documentNumber: "主席令第四十五号",
  effectiveFrom: "2021-01-01",
  effectiveTo: null,
  sourceUrl: "https://example.test",
  number: 586,
  path: ["第三编 合同"],
  text: TEXT,
  inForce: true,
  match: { cited: false },
};
const PLAN = JSON.stringify({ route: "research", question: "定金上限？", queries: ["定金 上限"], contractDate: null, eventDate: null });
const DRAFT = JSON.stringify({
  action: "answer",
  points: [{ text: "定金有上限。", citations: [{ ref: "[e1]", quote: "不得超过主合同标的额的百分之二十" }] }],
  conclusion: "最多百分之二十。",
  suggestions: [],
  caveats: [],
});

/** The whole way from HTTP to PostgreSQL with the real agent and checkpointer; only the model and search are fake. */
describe.skipIf(!hasDatabase)("answering again after a failure", () => {
  let test: TestDatabase;
  const search = vi.fn(async () => ({ evidence: [EVIDENCE], degraded: false }));
  const retriever: Retriever = { search };

  /** A new app, agent and checkpointer each time, like a restarted server. */
  function server(llm: FakeProvider) {
    const store = createConversationStore(test.db);
    const agent = createAgent({
      llm,
      retriever,
      maxRevisions: 1,
      maxSteps: 24,
      maxRunMs: 5_000,
      today: () => "2026-12-15",
      checkpointer: createCheckpointer(test.pool),
    });
    return createApp({
      probes: { db: async () => true },
      corsOrigins: [],
      version: "0.0.0-test",
      chat: createChatService(agent, store),
      conversations: createConversationService(store, 90),
      laws: { search: unusedSearch },
      rateLimiter: createRateLimiter(createRateLimitStore(test.db), { ipPerHour: 100, ipPerDay: 100, dailyTotal: 100 }),
    });
  }

  async function ask(app: ReturnType<typeof createApp>, body: object): Promise<ChatEvent[]> {
    const res = await app.request("/api/v1/chat", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    });
    return (await res.text())
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => ChatEventSchema.parse(JSON.parse(l.slice(6))));
  }

  const saved = async () => Number((await test.pool.query("SELECT count(*) FROM checkpoints")).rows[0].count);

  beforeAll(async () => {
    test = await createTestDatabase();
    await setupCheckpointer(test.pool);
  });
  afterAll(() => test.drop());
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("goes on from the last finished step after a restart", async () => {
    const failing = new FakeProvider([PLAN, new LLMError("timeout", "slow")]);
    const first = await ask(server(failing), { content: "定金最多多少？" });
    expect(first.at(-1)).toMatchObject({ type: "error", error: { code: "llm_timeout" } });
    const conversationId = (first[0] as Extract<ChatEvent, { type: "start" }>).conversationId;
    expect(await saved()).toBeGreaterThan(0);
    const searches = search.mock.calls.length;

    const fresh = new FakeProvider([DRAFT]);
    const second = await ask(server(fresh), { conversationId, retry: true });
    expect(second.map((e) => e.type)).toEqual(["start", "step", "step", "answer", "done"]);
    // Only analysis and verification ran again: one model call, no search.
    expect(fresh.requests).toHaveLength(1);
    expect(search).toHaveBeenCalledTimes(searches);
    // The saved steps are gone once the answer is stored.
    expect(await saved()).toBe(0);
  });

  it("clears out steps that can no longer be resumed", async () => {
    const first = await ask(server(new FakeProvider([PLAN, new LLMError("timeout", "slow")])), { content: "违约金呢？" });
    const conversationId = (first[0] as Extract<ChatEvent, { type: "start" }>).conversationId;
    expect(await removeStaleCheckpoints(test.pool)).toBe(0);
    await test.pool.query("DELETE FROM conversations WHERE id = $1", [conversationId]);
    expect(await removeStaleCheckpoints(test.pool)).toBe(1);
    expect(await saved()).toBe(0);
  });
});
