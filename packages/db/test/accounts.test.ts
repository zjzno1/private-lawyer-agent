import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accountOwner, createAccountStore, createConversationStore, type AccountStore } from "../src/index";
import { createTestDatabase, hasDatabase, type TestDatabase } from "./test-database";

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

describe.skipIf(!hasDatabase)("account store", () => {
  let test: TestDatabase;
  let store: AccountStore;
  beforeAll(async () => {
    test = await createTestDatabase();
    store = createAccountStore(test.db);
  });
  afterAll(() => test.drop());

  it("refuses a name that is taken, also when two sign up at once", async () => {
    const results = await Promise.all([store.createUser("alice", "h1"), store.createUser("alice", "h2")]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.findUser("alice")).toMatchObject({ username: "alice" });
    expect(await store.findUser("nobody")).toBeUndefined();
  });

  it("finds a session with its user until it expires", async () => {
    const user = (await store.createUser("bob", "h"))!;
    await store.createSession("live", user.id, inDays(1));
    await store.createSession("old", user.id, inDays(-1));
    expect(await store.findSession("live")).toMatchObject({ userId: user.id, username: "bob" });
    expect(await store.findSession("old")).toBeUndefined();
    expect(await store.findSession("unknown")).toBeUndefined();

    await store.extendSession("live", inDays(30));
    expect((await store.findSession("live"))!.expiresAt.getTime()).toBeGreaterThan(inDays(29).getTime());

    expect(await store.removeExpiredSessions()).toBe(1);
    await store.deleteSession("live");
    expect(await store.findSession("live")).toBeUndefined();
  });

  it("logs out every other browser", async () => {
    const user = (await store.createUser("carol", "h"))!;
    for (const token of ["c1", "c2", "c3"]) await store.createSession(token, user.id, inDays(1));
    expect(await store.deleteSessions(user.id, "c2")).toBe(2);
    expect(await store.findSession("c2")).toBeDefined();
    expect(await store.deleteSessions(user.id)).toBe(1);
  });

  it("deletes an account with its sessions and conversations, and nobody else's", async () => {
    const conversations = createConversationStore(test.db);
    const dave = (await store.createUser("dave", "h"))!;
    const erin = (await store.createUser("erin", "h"))!;
    await store.createSession("d1", dave.id, inDays(1));
    const mine = (await conversations.ask(accountOwner(dave.id), "q"))!;
    const theirs = (await conversations.ask(accountOwner(erin.id), "q"))!;

    await store.deleteUser(dave.id);
    expect(await store.getUser(dave.id)).toBeUndefined();
    expect(await store.findSession("d1")).toBeUndefined();
    expect(await conversations.get(accountOwner(dave.id), mine.conversationId)).toBeUndefined();
    expect(await conversations.get(accountOwner(erin.id), theirs.conversationId)).toBeDefined();
  });

  it("moves a visitor's conversations into an account", async () => {
    const conversations = createConversationStore(test.db);
    const a = (await conversations.ask("visitor-x", "一"))!;
    await conversations.ask("visitor-x", "二");
    await conversations.ask("visitor-y", "三");
    expect(await conversations.transfer("visitor-x", "user:x")).toBe(2);
    expect(await conversations.transfer("user:x", "user:x")).toBe(0);
    expect(await conversations.get("visitor-x", a.conversationId)).toBeUndefined();
    expect((await conversations.list("user:x")).map((c) => c.title).sort()).toEqual(["一", "二"]);
    expect(await conversations.list("visitor-y")).toHaveLength(1);
  });
});
