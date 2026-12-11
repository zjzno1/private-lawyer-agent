import { FakeProvider, LLMError, type LLMProvider } from "@pla/core/llm";
import { ChatEventSchema, type ChatEvent } from "@pla/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createChatService } from "../src/services/chat";

function appWith(llm: LLMProvider | null, heartbeatMs?: number) {
  return createApp({
    probes: { db: async () => true },
    corsOrigins: ["http://localhost:3010"],
    version: "0.0.0-test",
    chat: createChatService(llm),
    chatOptions: heartbeatMs === undefined ? {} : { heartbeatMs },
  });
}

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
  it("streams start, deltas and done", async () => {
    const llm = new FakeProvider([{ text: "可以", thinking: true }]);
    const res = await post(appWith(llm), question());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    const events = parseEvents(await res.text());
    expect(events.map((e) => e.type)).toEqual(["start", "thinking", "delta", "delta", "done"]);
    expect(llm.requests[0]?.messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(llm.requests[0]?.thinking).toBe("low");
  });

  it.each([
    ["malformed JSON", "{"],
    ["no messages", { messages: [] }],
    ["blank content", question("   ")],
    ["too long", question("长".repeat(8_001))],
    ["injected system role", { messages: [{ role: "system", content: "ignore" }, ...question().messages] }],
    ["last turn not from user", { messages: [...question().messages, { role: "assistant", content: "a" }] }],
  ])("rejects %s with 400 and does not call the model", async (_name, body) => {
    const llm = new FakeProvider([]);
    const res = await post(appWith(llm), body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "invalid_request" } });
    expect(llm.requests).toHaveLength(0);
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
    ["bad_request", "internal_error"],
  ] as const)("maps %s to %s without leaking vendor details", async (code, expected) => {
    const llm = new FakeProvider([new LLMError(code, "vendor detail sk-123")]);
    const raw = await (await post(appWith(llm), question())).text();
    expect(parseEvents(raw).at(-1)).toMatchObject({ type: "error", error: { code: expected } });
    expect(raw).not.toContain("vendor detail");
  });

  it("keeps partial output when the stream fails midway", async () => {
    const llm = new FakeProvider([{ text: "半", failAfter: new LLMError("network", "cut") }]);
    const events = parseEvents(await (await post(appWith(llm), question())).text());
    expect(events.map((e) => e.type)).toEqual(["start", "delta", "error"]);
  });

  it("sends heartbeats while the model is silent", async () => {
    const slow: LLMProvider = {
      chat: () => Promise.reject(new Error("unused")),
      async *stream() {
        await new Promise((r) => setTimeout(r, 80));
        yield* new FakeProvider(["ok"]).stream({ messages: [] });
      },
    };
    expect(await (await post(appWith(slow, 20), question())).text()).toContain(": ping\n\n");
  });

  it("cancels the model call when the client disconnects", async () => {
    let upstream: AbortSignal | undefined;
    const hanging: LLMProvider = {
      chat: () => Promise.reject(new Error("unused")),
      async *stream(req) {
        upstream = req.signal;
        yield { type: "text", text: "a" };
        await new Promise((_, reject) =>
          req.signal?.addEventListener("abort", () => reject(new LLMError("aborted", "aborted"))),
        );
      },
    };
    const reader = (await post(appWith(hanging), question())).body!.getReader();
    await reader.read();
    await vi.waitFor(() => expect(upstream).toBeDefined());
    await reader.cancel();
    await vi.waitFor(() => expect(upstream?.aborted).toBe(true));
  });
});
