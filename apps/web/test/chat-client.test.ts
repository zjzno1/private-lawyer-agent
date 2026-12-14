import { VisitorTokenSchema } from "@pla/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteConversation, streamChat } from "../lib/chat-client";
import { readSseData } from "../lib/sse";
import { toMessages } from "../lib/use-chat";

function bodyOf(chunks: (string | Uint8Array)[], onCancel?: () => void): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const queue = [...chunks];
  return new ReadableStream({
    pull(controller) {
      const next = queue.shift();
      if (next === undefined) controller.close();
      else controller.enqueue(typeof next === "string" ? encoder.encode(next) : next);
    },
    cancel: onCancel,
  });
}

async function readAll(chunks: (string | Uint8Array)[]) {
  const out: string[] = [];
  for await (const data of readSseData(bodyOf(chunks))) out.push(data);
  return out;
}

describe("readSseData", () => {
  it("splits several events in one chunk and joins events split across chunks", async () => {
    expect(await readAll(["data: a\n\ndata: b\n\nda", "ta: c", "\n", "\n"])).toEqual(["a", "b", "c"]);
  });

  it("survives any byte boundary, including inside a Chinese character", async () => {
    const bytes = new TextEncoder().encode("data: 违约金\r\n\r\ndata: 定金\r\n\r\n");
    for (let i = 1; i < bytes.length; i++) {
      expect(await readAll([bytes.slice(0, i), bytes.slice(i)])).toEqual(["违约金", "定金"]);
    }
  });

  it("ignores heartbeats, joins multi-line data and drops an unfinished event", async () => {
    expect(await readAll([": ping\n\n", "event: x\ndata: 1\ndata: 2\n\n", "data: cut"])).toEqual(["1\n2"]);
  });

  it("closes the connection when the reader stops early", async () => {
    const cancelled = vi.fn();
    for await (const _ of readSseData(bodyOf(["data: a\n\n", "data: b\n\n", "data: c\n\n"], cancelled))) break;
    expect(cancelled).toHaveBeenCalled();
  });
});

describe("toMessages", () => {
  const answer = { kind: "notice" as const, text: "你好" };

  it("shows stored answers and marks unanswered questions, so that they can be retried", () => {
    const messages = toMessages([
      { question: "问一", answer, steps: [{ name: "understand" }] },
      { question: "问二", answer: null, steps: [] },
    ]);
    expect(messages.map((m) => [m.role, m.content, m.status])).toEqual([
      ["user", "问一", "done"],
      ["assistant", "", "done"],
      ["user", "问二", "done"],
      ["assistant", "", "error"],
    ]);
    expect(messages[1]).toMatchObject({ answer, steps: [{ name: "understand" }] });
    expect(new Set(messages.map((m) => m.id)).size).toBe(4);
  });
});

describe("visitorToken", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  const load = async () => (await import("../lib/visitor")).visitorToken;

  it("creates a valid token once and keeps it", async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => stored.set(k, v),
    });
    const token = (await load())();
    expect(VisitorTokenSchema.safeParse(token).success).toBe(true);
    vi.resetModules();
    expect((await load())()).toBe(token);
  });

  it("still works when the browser blocks storage", async () => {
    const blocked = () => {
      throw new Error("SecurityError");
    };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });
    const visitorToken = await load();
    expect(visitorToken()).toBe(visitorToken());
  });
});

describe("streamChat", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const run = async (res: Response) => {
    vi.stubGlobal("fetch", async () => res);
    const types: string[] = [];
    for await (const e of streamChat({ content: "q" }, new AbortController().signal)) types.push(e.type);
    return types;
  };

  it("ends on the final event", async () => {
    const error = { type: "error", error: { code: "llm_busy", message: "busy" } };
    expect(await run(new Response(bodyOf(['data: {"type":"start","conversationId":"0b0e8f3a-53a4-4f0e-9c55-0d6f5f8f7a11"}\n\n', `data: ${JSON.stringify(error)}\n\n`])))).toEqual([
      "start",
      "error",
    ]);
  });

  it("throws when the connection drops before a final event", async () => {
    await expect(run(new Response(bodyOf(['data: {"type":"start","conversationId":"0b0e8f3a-53a4-4f0e-9c55-0d6f5f8f7a11"}\n\n'])))).rejects.toThrow("ended before completion");
  });

  it("surfaces the API error message, and survives a non-JSON error page", async () => {
    const body = JSON.stringify({ error: { code: "invalid_request", message: "bad" } });
    await expect(run(new Response(body, { status: 400 }))).rejects.toThrow("bad");
    await expect(run(new Response("<html>", { status: 502 }))).rejects.toThrow("502");
    const limited = JSON.stringify({ error: { code: "rate_limited", message: "提问太频繁，请 15 分钟后再试。" } });
    await expect(run(new Response(limited, { status: 429 }))).rejects.toThrow("15 分钟");
  });
});

describe("deleteConversation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the token in a header, and treats an already deleted conversation as success", async () => {
    const gone = JSON.stringify({ error: { code: "not_found", message: "gone" } });
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(gone, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    await deleteConversation("abc");
    const [url, init] = fetch.mock.calls[0]!;
    const token = (init.headers as Record<string, string>).Authorization!;
    expect(token).toMatch(/^Bearer [0-9a-f]{64}$/);
    expect(url).not.toContain(token.slice(7));

    vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));
    await expect(deleteConversation("abc")).rejects.toThrow("500");
  });
});
