import type { Agent, AgentEvent } from "@pla/core/agent";
import type { ConversationStore } from "@pla/db";
import { ChatEventSchema, type ChatEvent, type ConversationTurn } from "@pla/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createChatService } from "../src/services/chat";
import { createConversationService } from "../src/services/conversations";
import type { RateLimiter } from "../src/services/rate-limit";
import { createRunRegistry, type RunEvent } from "../src/services/runs";

const ID = "0b0e8f3a-53a4-4f0e-9c55-0d6f5f8f7a11";
const START: ChatEvent = { type: "start", conversationId: ID };
const STEP: ChatEvent = { type: "step", step: { name: "understand" } };
const DONE: ChatEvent = { type: "done" };

/** A source of events released one at a time by the test. */
function controlled() {
  const queue: ChatEvent[] = [];
  let wake: (() => void) | undefined;
  let signal: AbortSignal | undefined;
  return {
    push(...events: ChatEvent[]) {
      queue.push(...events);
      wake?.();
    },
    get signal() {
      return signal;
    },
    async *produce(s: AbortSignal): AsyncGenerator<ChatEvent> {
      signal = s;
      for (;;) {
        while (queue.length > 0) {
          const event = queue.shift()!;
          yield event;
          if (event.type === "done") return;
        }
        if (s.aborted) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
          s.addEventListener("abort", () => resolve(), { once: true });
        });
      }
    },
  };
}

async function take(events: AsyncIterable<RunEvent>, n: number): Promise<RunEvent[]> {
  const got: RunEvent[] = [];
  if (n === 0) return got;
  for await (const e of events) {
    got.push(e);
    if (got.length === n) break;
  }
  return got;
}

describe("run registry", () => {
  it("replays what a reconnecting client missed, then goes on live", async () => {
    const runs = createRunRegistry();
    const source = controlled();
    const id = runs.start("o", false, (s) => source.produce(s));
    source.push(START, STEP);

    const first = new AbortController();
    expect((await take(runs.follow("o", id, 0, first.signal)!, 2)).map((e) => e.seq)).toEqual([1, 2]);
    first.abort();

    source.push(STEP);
    const again = runs.follow("o", id, 1, new AbortController().signal)!;
    const pending = take(again, 3);
    source.push(DONE);
    expect((await pending).map((e) => [e.seq, e.event.type])).toEqual([
      [2, "step"],
      [3, "step"],
      [4, "done"],
    ]);
  });

  it("keeps runs apart by owner", () => {
    const runs = createRunRegistry();
    const id = runs.start("alice", false, (s) => controlled().produce(s));
    expect(runs.follow("bob", id, 0, new AbortController().signal)).toBeUndefined();
    expect(runs.exists("bob", id)).toBe(false);
    expect(runs.cancel("bob", id)).toBe(false);
    expect(runs.follow("alice", "no-such-run", 0, new AbortController().signal)).toBeUndefined();
    runs.cancel("alice", id);
  });

  it("cancels a visitor's run when nobody comes back within the grace time", async () => {
    vi.useFakeTimers();
    try {
      const runs = createRunRegistry({ graceMs: 30_000 });
      const source = controlled();
      const ended = vi.fn();
      const id = runs.start("o", false, (s) => source.produce(s), ended);
      source.push(START);
      const leave = new AbortController();
      const following = take(runs.follow("o", id, 0, leave.signal)!, 2);
      await vi.advanceTimersByTimeAsync(0);
      leave.abort();
      await following;

      await vi.advanceTimersByTimeAsync(29_000);
      expect(source.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(source.signal?.aborted).toBe(true);
      await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
      expect(runs.running()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not cancel a visitor who reconnects in time", async () => {
    vi.useFakeTimers();
    try {
      const runs = createRunRegistry({ graceMs: 30_000 });
      const source = controlled();
      const id = runs.start("o", false, (s) => source.produce(s));
      source.push(START);
      const leave = new AbortController();
      const first = take(runs.follow("o", id, 0, leave.signal)!, 2);
      await vi.advanceTimersByTimeAsync(0);
      leave.abort();
      await first;
      await vi.advanceTimersByTimeAsync(20_000);

      const back = take(runs.follow("o", id, 1, new AbortController().signal)!, 1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(source.signal?.aborted).toBe(false);
      source.push(DONE);
      expect((await back)[0]!.event).toEqual(DONE);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets an account's run go on with nobody listening", async () => {
    vi.useFakeTimers();
    try {
      const runs = createRunRegistry({ graceMs: 1_000 });
      const source = controlled();
      const id = runs.start("user:1", true, (s) => source.produce(s));
      const leave = new AbortController();
      const following = take(runs.follow("user:1", id, 0, leave.signal)!, 1);
      leave.abort();
      await following;
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(source.signal?.aborted).toBe(false);
      expect(runs.running()).toBe(1);
      runs.cancel("user:1", id);
    } finally {
      vi.useRealTimers();
    }
  });

  it("finds the run of a conversation and forgets finished runs after a while", async () => {
    vi.useFakeTimers();
    try {
      const runs = createRunRegistry({ keepFinishedMs: 60_000 });
      const id = runs.start("o", false, async function* () {
        yield START;
        yield DONE;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(runs.active("o", ID)).toBe(id);
      expect(runs.active("other", ID)).toBeUndefined();
      // Still there just after the end, for a client that reconnects late.
      expect((await take(runs.follow("o", id, 0, new AbortController().signal)!, 2)).map((e) => e.event.type)).toEqual([
        "start",
        "done",
      ]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(runs.exists("o", id)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("reconnecting over HTTP", () => {
  const TOKEN = { Authorization: `Bearer ${"t".repeat(32)}` };
  const OTHER = { Authorization: `Bearer ${"u".repeat(32)}` };
  const usage = { model: "fake", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0, estimatedCostUsd: 0, latencyMs: 1, attempts: 1 };

  let release: () => void;
  let upstream: AbortSignal | undefined;
  let released: ReturnType<typeof vi.fn<() => void>>;
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    upstream = undefined;
    released = vi.fn<() => void>();
  });
  afterEach(() => vi.restoreAllMocks());

  /** Sends a step, waits for the test, then answers. */
  const agent: Agent = {
    version: "test",
    async *run(_turns, { signal } = {}) {
      upstream = signal;
      yield { type: "step", step: { name: "understand" } } satisfies AgentEvent;
      await new Promise<void>((resolve, reject) => {
        release = resolve;
        // The client may have left before this point.
        if (signal?.aborted) reject(new Error("aborted"));
        signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
      yield { type: "answer", answer: { kind: "notice", text: "答" }, usage, evidenceIds: [] };
    },
  };

  function appWith(store: Partial<ConversationStore> = {}) {
    const turns: ConversationTurn[] = [];
    const memory: ConversationStore = {
      list: async () => [],
      get: async () => undefined,
      ask: async (_o, question) => {
        turns.push({ question, answer: null, steps: [] });
        return { conversationId: ID, position: turns.length, turns: [...turns] };
      },
      reopen: async () => undefined,
      saveAnswer: async () => true,
      remove: async () => false,
      transfer: async () => 0,
      removeExpired: async () => 0,
      ...store,
    };
    const limiter: RateLimiter = { admit: async () => ({ ok: true, release: released }), removeOld: async () => 0 };
    return createApp({
      probes: { db: async () => true },
      corsOrigins: ["http://localhost:3010"],
      version: "0.0.0-test",
      chat: createChatService(agent, memory),
      conversations: createConversationService(memory, 90),
      laws: { search: () => Promise.reject(new Error("unused")) },
      rateLimiter: limiter,
      chatOptions: { reconnectGraceMs: 30_000 },
    });
  }

  /** Reads SSE blocks until `n` events have arrived. */
  async function read(reader: ReadableStreamDefaultReader<Uint8Array>, n: number) {
    const events: { id: string; event: ChatEvent }[] = [];
    const decoder = new TextDecoder();
    let buffer = "";
    while (events.length < n) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const id = block.match(/^id: ?(.*)$/m)?.[1];
        const data = block.match(/^data: ?(.*)$/m)?.[1];
        if (id && data) events.push({ id, event: ChatEventSchema.parse(JSON.parse(data)) });
      }
    }
    return events;
  }
  const post = (app: ReturnType<typeof appWith>) =>
    app.request("/api/v1/chat", { method: "POST", headers: { ...TOKEN, "Content-Type": "application/json" }, body: JSON.stringify({ content: "问题" }) });

  it("numbers events, and a reconnect gets what was missed and the rest", async () => {
    const app = appWith();
    const reader = (await post(app)).body!.getReader();
    const first = await read(reader, 2);
    expect(first.map((e) => e.event.type)).toEqual(["start", "step"]);
    const [runId, seq] = first[1]!.id.split(":");
    expect(seq).toBe("2");
    expect(first[0]!.id).toBe(`${runId}:1`);
    await reader.cancel();

    // The answer goes on without the client.
    await new Promise((r) => setTimeout(r, 10));
    expect(upstream?.aborted).toBe(false);
    release();

    const again = await app.request(`/api/v1/runs/${runId}/events`, { headers: { ...TOKEN, "Last-Event-ID": `${runId}:1` } });
    expect(again.headers.get("Content-Type")).toContain("text/event-stream");
    const rest = await read(again.body!.getReader(), 3);
    expect(rest.map((e) => [e.id, e.event.type])).toEqual([
      [`${runId}:2`, "step"],
      [`${runId}:3`, "answer"],
      [`${runId}:4`, "done"],
    ]);
    await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());

    const byQuery = await app.request(`/api/v1/runs/${runId}/events?after=3`, { headers: TOKEN });
    expect((await read(byQuery.body!.getReader(), 1)).map((e) => e.event.type)).toEqual(["done"]);
  });

  it("finds the run of a conversation after a reload, and hides it from others", async () => {
    const app = appWith();
    const reader = (await post(app)).body!.getReader();
    const [start] = await read(reader, 1);
    const runId = start!.id.split(":")[0];

    const found = await app.request(`/api/v1/runs?conversationId=${ID}`, { headers: TOKEN });
    expect(await found.json()).toEqual({ runId });
    expect((await app.request(`/api/v1/runs?conversationId=${ID}`, { headers: OTHER })).status).toBe(404);
    expect((await app.request(`/api/v1/runs/${runId}/events`, { headers: OTHER })).status).toBe(404);
    expect((await app.request(`/api/v1/runs/${runId}/cancel`, { method: "POST", headers: OTHER })).status).toBe(404);
    expect((await app.request(`/api/v1/runs/not-a-uuid/events`, { headers: TOKEN })).status).toBe(404);
    expect((await app.request(`/api/v1/runs?conversationId=${ID}`)).status).toBe(401);

    expect((await app.request(`/api/v1/runs/${runId}/cancel`, { method: "POST", headers: TOKEN })).status).toBe(204);
    await vi.waitFor(() => expect(upstream?.aborted).toBe(true));
    await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());
    await reader.cancel();
  });

  it("cancels at once if the client leaves before it has heard of the run", async () => {
    let storeQuestion!: () => void;
    const held = new Promise<void>((resolve) => (storeQuestion = resolve));
    const app = appWith({
      ask: async () => {
        await held;
        return { conversationId: ID, position: 1, turns: [{ question: "问题", answer: null, steps: [] }] };
      },
    });
    const res = await post(app);
    await res.body!.cancel();
    storeQuestion();
    await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());
    // The model was either never called or called with a signal that is already aborted.
    expect(upstream === undefined || upstream.aborted).toBe(true);
  });
});
