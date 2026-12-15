import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConversationStore, removeStaleCheckpoints, setupCheckpointer, type ConversationStore } from "../src/index";
import { createTestDatabase, hasDatabase, type TestDatabase } from "./test-database";

describe.skipIf(!hasDatabase)("saved agent steps", () => {
  let test: TestDatabase;
  let store: ConversationStore;
  beforeAll(async () => {
    test = await createTestDatabase();
    await setupCheckpointer(test.pool);
    await setupCheckpointer(test.pool); // a second migration run changes nothing
    store = createConversationStore(test.db);
  });
  afterAll(() => test.drop());

  /** One saved step plus a pending write, as LangGraph leaves them after a failed run. */
  const save = async (thread: string) => {
    await test.pool.query("INSERT INTO checkpoints (thread_id, checkpoint_id, checkpoint) VALUES ($1, 'c1', '{}')", [thread]);
    await test.pool.query(
      "INSERT INTO checkpoint_writes (thread_id, checkpoint_id, task_id, idx, channel, blob) VALUES ($1, 'c1', 't', 0, 'x', '\\x00')",
      [thread],
    );
  };
  const threads = async () =>
    (await test.pool.query<{ thread_id: string }>("SELECT thread_id FROM checkpoints UNION SELECT thread_id FROM checkpoint_writes ORDER BY 1")).rows.map(
      (r) => r.thread_id,
    );

  it("keeps the steps of unanswered questions and removes the rest", async () => {
    const open = (await store.ask("o1", "还没回答"))!;
    const answered = (await store.ask("o1", "已回答"))!;
    await store.saveAnswer(answered, { kind: "notice", text: "答" }, []);
    const deleted = (await store.ask("o1", "对话已删除"))!;

    await save(`${open.conversationId}:${open.position}@v1`);
    await save(`${open.conversationId}:${open.position}@v2`);
    await save(`${answered.conversationId}:${answered.position}@v1`);
    await save(`${deleted.conversationId}:${deleted.position}@v1`);
    await store.remove("o1", deleted.conversationId);

    expect(await removeStaleCheckpoints(test.pool)).toBe(2);
    expect(await threads()).toEqual([`${open.conversationId}:${open.position}@v1`, `${open.conversationId}:${open.position}@v2`]);
    expect(await removeStaleCheckpoints(test.pool)).toBe(0);
  });
});
