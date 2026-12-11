import { afterEach, describe, expect, it, vi } from "vitest";
import { streamChat, toHistory } from "../lib/chat-client";
import { readSseData } from "../lib/sse";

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

describe("toHistory", () => {
  const u = (content: string) => ({ role: "user" as const, content });
  const a = (content: string) => ({ role: "assistant" as const, content });

  it("drops empty answers", () => {
    expect(toHistory([u("1"), a(""), u("2")])).toEqual([u("1"), u("2")]);
  });

  it("keeps the latest turns and starts with a user turn", () => {
    const turns = Array.from({ length: 15 }, (_, i) => [u(`q${i}`), a(`a${i}`)]).flat();
    const history = toHistory([...turns, u("last")]);
    expect(history.length).toBeLessThanOrEqual(20);
    expect(history[0]?.role).toBe("user");
    expect(history.at(-1)).toEqual(u("last"));
  });
});

describe("streamChat", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const run = async (res: Response) => {
    vi.stubGlobal("fetch", async () => res);
    const types: string[] = [];
    for await (const e of streamChat([{ role: "user", content: "q" }], new AbortController().signal)) types.push(e.type);
    return types;
  };

  it("ends on the final event", async () => {
    const error = { type: "error", error: { code: "llm_busy", message: "busy" } };
    expect(await run(new Response(bodyOf(['data: {"type":"start"}\n\n', `data: ${JSON.stringify(error)}\n\n`])))).toEqual([
      "start",
      "error",
    ]);
  });

  it("throws when the connection drops before a final event", async () => {
    await expect(run(new Response(bodyOf(['data: {"type":"start"}\n\n'])))).rejects.toThrow("ended before completion");
  });

  it("surfaces the API error message, and survives a non-JSON error page", async () => {
    const body = JSON.stringify({ error: { code: "invalid_request", message: "bad" } });
    await expect(run(new Response(body, { status: 400 }))).rejects.toThrow("bad");
    await expect(run(new Response("<html>", { status: 502 }))).rejects.toThrow("502");
  });
});
