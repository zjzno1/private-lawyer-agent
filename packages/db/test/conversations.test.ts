import type { Answer } from "@pla/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConversationStore, type ConversationStore } from "../src/index";
import { createTestDatabase, hasDatabase, type TestDatabase } from "./test-database";

const ANSWER: Answer = { kind: "notice", text: "答" };

describe.skipIf(!hasDatabase)("conversation store", () => {
  let test: TestDatabase;
  let store: ConversationStore;
  beforeAll(async () => {
    test = await createTestDatabase();
    store = createConversationStore(test.db);
  });
  afterAll(() => test.drop());

  const count = async (id: string) =>
    Number((await test.pool.query("SELECT count(*) FROM conversation_turns WHERE conversation_id = $1", [id])).rows[0].count);

  it("numbers questions that arrive at the same time one after the other", async () => {
    const { conversationId } = (await store.ask("o1", "q0"))!;
    const turns = await Promise.all(Array.from({ length: 8 }, (_, i) => store.ask("o1", `q${i + 1}`, conversationId)));
    expect(turns.map((t) => t!.position).sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("keeps each answer with its question and never overwrites one", async () => {
    const first = (await store.ask("o2", "一"))!;
    const second = (await store.ask("o2", "二", first.conversationId))!;
    expect(await store.saveAnswer(second, { kind: "notice", text: "答二" }, [])).toBe(true);
    expect(await store.saveAnswer(first, { kind: "notice", text: "答一" }, [{ name: "verify" }])).toBe(true);
    expect(await store.saveAnswer(first, ANSWER, [])).toBe(false);
    const { turns } = (await store.get("o2", first.conversationId))!;
    expect(turns).toEqual([
      { question: "一", answer: { kind: "notice", text: "答一" }, steps: [{ name: "verify" }] },
      { question: "二", answer: { kind: "notice", text: "答二" }, steps: [] },
    ]);
  });

  it("does not save an answer to a conversation deleted meanwhile", async () => {
    const turn = (await store.ask("o3", "q"))!;
    expect(await store.remove("o3", turn.conversationId)).toBe(true);
    expect(await store.saveAnswer(turn, ANSWER, [])).toBe(false);
    expect(await count(turn.conversationId)).toBe(0);
  });

  it("lists the most recently used conversation first, under a short title", async () => {
    const a = (await store.ask("o4", "  第一行\n第二行  "))!;
    const b = (await store.ask("o4", "😀".repeat(50)))!;
    await store.ask("o4", "再问", a.conversationId);
    expect(await store.list("o4")).toMatchObject([
      { id: a.conversationId, title: "第一行 第二行" },
      { id: b.conversationId, title: `${"😀".repeat(40)}…` },
    ]);
  });

  it("does nothing for another owner", async () => {
    const { conversationId } = (await store.ask("o5", "q"))!;
    expect(await store.ask("x", "q2", conversationId)).toBeUndefined();
    expect(await store.reopen("x", conversationId)).toBeUndefined();
    expect(await store.get("x", conversationId)).toBeUndefined();
    expect(await store.remove("x", conversationId)).toBe(false);
    expect(await count(conversationId)).toBe(1);
  });

  it("deletes only what has expired", async () => {
    const old = (await store.ask("o6", "old"))!;
    const recent = (await store.ask("o6", "recent"))!;
    const age = (id: string, days: number) =>
      test.pool.query("UPDATE conversations SET updated_at = now() - make_interval(days => $2) WHERE id = $1", [id, days]);
    await age(old.conversationId, 91);
    await age(recent.conversationId, 89);
    expect(await store.removeExpired(90)).toBe(1);
    expect(await count(old.conversationId)).toBe(0);
    expect((await store.list("o6")).map((c) => c.id)).toEqual([recent.conversationId]);
  });
});
