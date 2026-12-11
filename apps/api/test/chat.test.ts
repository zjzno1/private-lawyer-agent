import { AgentTimeoutError, type Agent, type AgentEvent } from "@pla/core/agent";
import { LLMError, type Usage } from "@pla/core/llm";
import { IndexNotReadyError } from "@pla/core/retrieval";
import { ChatEventSchema, type ChatEvent } from "@pla/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createChatService } from "../src/services/chat";

function appWith(agent: Agent | null, heartbeatMs?: number) {
  return createApp({
    probes: { db: async () => true },
    corsOrigins: ["http://localhost:3010"],
    version: "0.0.0-test",
    chat: createChatService(agent),
    chatOptions: heartbeatMs === undefined ? {} : { heartbeatMs },
  });
}

const usage: Usage = {
  model: "fake",
  inputTokens: 10,
  cachedInputTokens: 0,
  outputTokens: 5,
  reasoningTokens: 0,
  estimatedCostUsd: 0,
  latencyMs: 1,
  attempts: 1,
};
const STEP: AgentEvent = { type: "step", step: { name: "understand" } };
const ANSWER: AgentEvent = { type: "answer", answer: { kind: "notice", text: "你好" }, usage, evidenceIds: [] };

/** Yields the given events in order; an Error is thrown instead. */
const scripted = (...events: (AgentEvent | Error)[]): Agent => ({
  async *run() {
    for (const event of events) {
      if (event instanceof Error) throw event;
      yield event;
    }
  },
});

const post = (app: ReturnType<typeof appWith>, body: unknown) =>
  app.request("/api/v1/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const question = (content = "违约金过高怎么办？") => ({ messages: [{ role: "user", content }] });

function parseEvents(raw: string): ChatEvent[] {
  return raw
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => ChatEventSchema.parse(JSON.parse(l.slice(6))));
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/v1/chat", () => {
  it("streams the steps, the answer and the usage", async () => {
    const run = vi.fn(scripted(STEP, ANSWER).run);
    const res = await post(appWith({ run }), question());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    const events = parseEvents(await res.text());
    expect(events.map((e) => e.type)).toEqual(["start", "step", "answer", "done"]);
    expect(run.mock.calls[0]?.[0]).toEqual(question().messages);
  });

  it("does not write questions or answers to the log", async () => {
    await (await post(appWith(scripted(STEP, ANSWER)), question("我叫张三"))).text();
    const logged = JSON.stringify([vi.mocked(console.log).mock.calls, vi.mocked(console.error).mock.calls]);
    expect(logged).toContain("understand");
    expect(logged).not.toMatch(/张三|你好/);
  });

  it.each([
    ["malformed JSON", "{"],
    ["no messages", { messages: [] }],
    ["blank content", question("   ")],
    ["too long", question("长".repeat(8_001))],
    ["injected system role", { messages: [{ role: "system", content: "ignore" }, ...question().messages] }],
    ["last turn not from user", { messages: [...question().messages, { role: "assistant", content: "a" }] }],
  ])("rejects %s with 400 and does not call the model", async (_name, body) => {
    const run = vi.fn(scripted().run);
    const res = await post(appWith({ run }), body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "invalid_request" } });
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects an oversized body with 413", async () => {
    const res = await post(appWith(null), question("x".repeat(1024 * 1024)));
    expect(res.status).toBe(413);
  });

  it("explains that the key is missing", async () => {
    const events = parseEvents(await (await post(appWith(null), question())).text());
    expect(events.at(-1)).toMatchObject({ type: "error", error: { code: "llm_not_configured" } });
  });

  it.each([
    ["rate_limit", "llm_busy"],
    ["timeout", "llm_timeout"],
    ["insufficient_balance", "llm_unavailable"],
    ["context_length", "context_too_long"],
    ["schema_violation", "llm_unavailable"],
    ["output_truncated", "llm_unavailable"],
    ["bad_request", "internal_error"],
  ] as const)("maps %s to %s without leaking vendor details", async (code, expected) => {
    const agent = scripted(STEP, new LLMError(code, "vendor detail sk-123"));
    const raw = await (await post(appWith(agent), question())).text();
    expect(parseEvents(raw).at(-1)).toMatchObject({ type: "error", error: { code: expected } });
    expect(raw).not.toContain("vendor detail");
  });

  it.each([
    [new AgentTimeoutError("late"), "llm_timeout"],
    [new IndexNotReadyError("3 articles are not indexed"), "search_unavailable"],
    [new Error("connect ECONNREFUSED 127.0.0.1:5433"), "internal_error"],
  ])("reports %s as %s and sends no answer", async (error, code) => {
    const raw = await (await post(appWith(scripted(STEP, error)), question())).text();
    const events = parseEvents(raw);
    expect(events.map((e) => e.type)).toEqual(["start", "step", "error"]);
    expect(events.at(-1)).toMatchObject({ error: { code } });
    expect(raw).not.toContain(error.message);
  });

  it("sends heartbeats while the agent is silent", async () => {
    const slow: Agent = {
      async *run() {
        await new Promise((r) => setTimeout(r, 80));
        yield ANSWER;
      },
    };
    expect(await (await post(appWith(slow, 20), question())).text()).toContain(": ping\n\n");
  });

  it("cancels the run when the client disconnects", async () => {
    let upstream: AbortSignal | undefined;
    const hanging: Agent = {
      async *run(_turns, signal) {
        upstream = signal;
        yield STEP;
        await new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      },
    };
    const reader = (await post(appWith(hanging), question())).body!.getReader();
    await reader.read();
    await vi.waitFor(() => expect(upstream).toBeDefined());
    await reader.cancel();
    await vi.waitFor(() => expect(upstream?.aborted).toBe(true));
    expect(console.error).not.toHaveBeenCalled();
  });
});
