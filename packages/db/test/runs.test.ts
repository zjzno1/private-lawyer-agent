import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConversationStore, createRunStore, type RunRecord, type RunStore } from "../src/index";
import { createTestDatabase, hasDatabase, type TestDatabase } from "./test-database";

const run = (overrides: Partial<RunRecord> = {}): RunRecord => ({
  conversationId: null,
  agentVersion: "v1",
  outcome: "research",
  errorCode: null,
  latencyMs: 12_000,
  llmCalls: 2,
  attempts: 3,
  inputTokens: 5_000,
  cachedInputTokens: 1_000,
  outputTokens: 900,
  reasoningTokens: 400,
  costUsd: 0.0018,
  spans: [
    {
      name: "understand",
      startMs: 0,
      durationMs: 900,
      error: null,
      detail: { route: "research" },
      calls: [
        {
          tier: "fast",
          thinking: "off",
          model: "deepseek-flash",
          startMs: 1,
          durationMs: 880,
          inputTokens: 2_000,
          cachedInputTokens: 1_000,
          outputTokens: 100,
          reasoningTokens: 0,
          costUsd: 0.0002,
          attempts: 1,
          finishReason: "stop",
          error: null,
        },
      ],
    },
  ],
  ...overrides,
});

describe.skipIf(!hasDatabase)("run store", () => {
  let test: TestDatabase;
  let store: RunStore;
  beforeAll(async () => {
    test = await createTestDatabase();
    store = createRunStore(test.db);
  });
  afterAll(() => test.drop());

  const setTime = (id: string, at: string) => test.pool.query("UPDATE agent_runs SET created_at = $2 WHERE id = $1", [id, at]);

  it("stores a run with its spans and lists runs since a time, oldest first", async () => {
    await store.record(run({ agentVersion: "list-a" }));
    await store.record(run({ agentVersion: "list-b", outcome: "error", errorCode: "rate_limit", costUsd: null }));
    const listed = (await store.list(new Date(Date.now() - 60_000))).filter((r) => r.agentVersion.startsWith("list-"));

    expect(listed.map((r) => r.agentVersion)).toEqual(["list-a", "list-b"]);
    expect(listed[0]).toMatchObject({ ...run({ agentVersion: "list-a" }), id: expect.any(String), createdAt: expect.any(Date) });
    expect(listed[1]).toMatchObject({ outcome: "error", errorCode: "rate_limit", costUsd: null });
  });

  it("leaves out runs before the given time", async () => {
    await store.record(run({ agentVersion: "old" }));
    const [old] = (await store.list(new Date(0))).filter((r) => r.agentVersion === "old");
    await setTime(old!.id, "2026-01-01T00:00:00Z");
    expect((await store.list(new Date("2026-06-01T00:00:00Z"))).some((r) => r.agentVersion === "old")).toBe(false);
  });

  it("deletes runs older than a time and keeps the rest", async () => {
    await store.record(run({ agentVersion: "expired" }));
    await store.record(run({ agentVersion: "kept" }));
    const all = await store.list(new Date(0));
    await setTime(all.find((r) => r.agentVersion === "expired")!.id, "2020-01-01T00:00:00Z");

    expect(await store.removeOld(new Date("2021-01-01T00:00:00Z"))).toBe(1);
    const versions = (await store.list(new Date(0))).map((r) => r.agentVersion);
    expect(versions).toContain("kept");
    expect(versions).not.toContain("expired");
  });

  it("keeps the run but forgets the conversation once it is deleted", async () => {
    const conversations = createConversationStore(test.db);
    const { conversationId } = (await conversations.ask("owner", "问题"))!;
    await store.record(run({ agentVersion: "linked", conversationId }));
    expect((await store.list(new Date(0))).find((r) => r.agentVersion === "linked")?.conversationId).toBe(conversationId);

    await conversations.remove("owner", conversationId);
    expect((await store.list(new Date(0))).find((r) => r.agentVersion === "linked")?.conversationId).toBeNull();
  });

  it("still stores a run whose conversation was deleted while it was running", async () => {
    await store.record(run({ agentVersion: "orphan", conversationId: "00000000-0000-4000-8000-000000000000" }));
    expect((await store.list(new Date(0))).find((r) => r.agentVersion === "orphan")?.conversationId).toBeNull();
  });
});
