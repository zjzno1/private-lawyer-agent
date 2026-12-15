import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAICompatibleProvider, type ChatChunk, type OpenAICompatibleOptions } from "../src/llm/index";

/**
 * Runs against a local HTTP server instead of a mocked SDK, so headers, SSE framing, timeouts and
 * disconnects behave as they do in production.
 */
type Handler = (res: ServerResponse, req: IncomingMessage) => void | Promise<void>;

let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  close = undefined;
});

async function setup(handlers: Handler[], overrides: Partial<OpenAICompatibleOptions> = {}) {
  const bodies: Record<string, unknown>[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += String(part);
    const handler = handlers[bodies.length];
    bodies.push(JSON.parse(raw) as Record<string, unknown>);
    if (!handler) return void res.writeHead(418).end("{}");
    await handler(res, req);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  close = () => {
    server.closeAllConnections();
    server.close();
  };
  const provider = new OpenAICompatibleProvider({
    vendor: "deepseek",
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    apiKey: "test-key",
    models: { main: "deepseek-flash", fast: "fast-model" },
    timeoutMs: 2_000,
    maxRetries: 2,
    ...overrides,
  });
  return { provider, bodies };
}

const USAGE = {
  prompt_tokens: 100,
  completion_tokens: 20,
  total_tokens: 120,
  prompt_tokens_details: { cached_tokens: 60 },
  completion_tokens_details: { reasoning_tokens: 5 },
};

const json =
  (status: number, body: unknown, headers: Record<string, string> = {}): Handler =>
  (res) =>
    void res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));

const completion = (content: string, finish_reason = "stop") =>
  json(200, { choices: [{ index: 0, message: { role: "assistant", content }, finish_reason }], usage: USAGE });

const failure = (status: number, message = "nope", headers = {}) => json(status, { error: { message } }, headers);

const sseHead = (res: ServerResponse) => res.writeHead(200, { "content-type": "text/event-stream" });
const event = (delta: object, finish_reason: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
const ending = `${event({}, "stop")}data: ${JSON.stringify({ choices: [], usage: USAGE })}\n\ndata: [DONE]\n\n`;

const ask = { messages: [{ role: "user" as const, content: "你好" }] };

async function collect(stream: AsyncIterable<ChatChunk>) {
  const chunks: ChatChunk[] = [];
  let error: unknown;
  try {
    for await (const c of stream) chunks.push(c);
  } catch (err) {
    error = err;
  }
  const text = chunks.map((c) => (c.type === "text" ? c.text : "")).join("");
  return { chunks, text, error };
}

describe("chat", () => {
  it("returns text and full usage", async () => {
    const { provider } = await setup([completion("答复")]);
    const res = await provider.chat(ask);
    expect(res).toMatchObject({
      text: "答复",
      finishReason: "stop",
      usage: {
        model: "deepseek-flash",
        inputTokens: 100,
        cachedInputTokens: 60,
        outputTokens: 20,
        reasoningTokens: 5,
        attempts: 1,
      },
    });
    expect(res.usage.estimatedCostUsd).toBeGreaterThan(0);
  });

  it("disables thinking explicitly, because the vendor enables it by default", async () => {
    const { provider, bodies } = await setup([completion("a"), completion("b")]);
    await provider.chat(ask);
    await provider.chat({ ...ask, thinking: "high", tier: "fast", json: true });
    expect(bodies[0]).toMatchObject({ model: "deepseek-flash", thinking: { type: "disabled" } });
    expect(bodies[1]).toMatchObject({
      model: "fast-model",
      thinking: { type: "enabled" },
      reasoning_effort: "high",
      response_format: { type: "json_object" },
    });
  });

  it("does not send vendor parameters to other endpoints", async () => {
    const { provider, bodies } = await setup([completion("a")], { vendor: "openai-compatible" });
    await provider.chat({ ...ask, thinking: "high" });
    expect(bodies[0]).not.toHaveProperty("thinking");
    expect(bodies[0]).not.toHaveProperty("reasoning_effort");
  });

  it("retries a 503 and counts the attempts", async () => {
    const { provider } = await setup([failure(503, "busy", { "retry-after": "0" }), completion("ok")]);
    expect((await provider.chat(ask)).usage.attempts).toBe(2);
  });

  it("gives up after maxRetries", async () => {
    const limited = failure(429, "slow down", { "retry-after": "0" });
    const { provider, bodies } = await setup([limited, limited, limited, limited]);
    await expect(provider.chat(ask)).rejects.toMatchObject({ code: "rate_limit", status: 429 });
    expect(bodies).toHaveLength(3);
  });

  it("does not wait for an excessive Retry-After", async () => {
    const { provider, bodies } = await setup([failure(429, "later", { "retry-after": "3600" })]);
    await expect(provider.chat(ask)).rejects.toMatchObject({ code: "rate_limit" });
    expect(bodies).toHaveLength(1);
  });

  it.each([
    [400, "invalid parameter", "bad_request"],
    [400, "This model's maximum context length is 1000000 tokens", "context_length"],
    [401, "bad key", "auth"],
    [402, "Insufficient Balance", "insufficient_balance"],
    [422, "invalid", "bad_request"],
  ])("does not retry HTTP %i (%s)", async (status, message, code) => {
    const { provider, bodies } = await setup([failure(status, message)]);
    await expect(provider.chat(ask)).rejects.toMatchObject({ code, retryable: false });
    expect(bodies).toHaveLength(1);
  });

  it("times out even when the server keeps the connection alive with blank lines", async () => {
    const { provider } = await setup(
      [
        async (res) => {
          res.writeHead(200, { "content-type": "application/json" });
          while (!res.destroyed) {
            res.write("\n");
            await sleep(20);
          }
        },
      ],
      { timeoutMs: 150, maxRetries: 0 },
    );
    await expect(provider.chat(ask)).rejects.toMatchObject({ code: "timeout" });
  });

  it("lets one request wait longer than the default, for a long reasoning answer", async () => {
    const slow: Handler = async (res, req) => {
      await sleep(300);
      await completion("{}")(res, req);
    };
    const { provider } = await setup([slow, slow], { timeoutMs: 150, maxRetries: 0 });
    await expect(provider.chat(ask)).rejects.toMatchObject({ code: "timeout" });
    await expect(provider.chat({ ...ask, timeoutMs: 1_000 })).resolves.toMatchObject({ text: "{}" });
  });

  it("reports an unreachable endpoint as a network error", async () => {
    const { provider } = await setup([], { baseURL: "http://127.0.0.1:1", maxRetries: 0 });
    await expect(provider.chat(ask)).rejects.toMatchObject({ code: "network" });
  });

  it("treats an interrupted generation as a provider error", async () => {
    const { provider } = await setup([completion("half", "insufficient_system_resource")], { maxRetries: 0 });
    await expect(provider.chat(ask)).rejects.toMatchObject({ code: "provider" });
  });

  it("stops waiting for a retry when the caller aborts", async () => {
    const controller = new AbortController();
    const { provider, bodies } = await setup([failure(503, "busy", { "retry-after": "10" })]);
    const pending = provider.chat({ ...ask, signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await expect(pending).rejects.toMatchObject({ code: "aborted" });
    expect(bodies).toHaveLength(1);
  });
});

describe("stream", () => {
  it("reports thinking once, hides the reasoning text, and ends with usage", async () => {
    const { provider, bodies } = await setup([
      (res) => {
        sseHead(res);
        res.write(": keep-alive\n\n");
        res.write(event({ reasoning_content: "secret 1" }) + event({ reasoning_content: "secret 2" }));
        res.end(event({ content: "违约" }) + event({ content: "责任" }) + ending);
      },
    ]);
    const { chunks, text } = await collect(provider.stream(ask));
    expect(text).toBe("违约责任");
    expect(chunks.map((c) => c.type)).toEqual(["thinking", "text", "text", "done"]);
    expect(JSON.stringify(chunks)).not.toContain("secret");
    expect(chunks.at(-1)).toMatchObject({ finishReason: "stop", usage: { inputTokens: 100, outputTokens: 20 } });
    expect(bodies[0]).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it("retries when the request fails before any output", async () => {
    const { provider } = await setup([
      failure(503, "busy", { "retry-after": "0" }),
      (res) => void sseHead(res).end(event({ content: "ok" }) + ending),
    ]);
    const { text, chunks } = await collect(provider.stream(ask));
    expect(text).toBe("ok");
    expect(chunks.at(-1)).toMatchObject({ usage: { attempts: 2 } });
  });

  it("does not retry after output started, and does not pass a cut-off answer as complete", async () => {
    const { provider, bodies } = await setup([(res) => void sseHead(res).end(event({ content: "半句" }))]);
    const { text, chunks, error } = await collect(provider.stream(ask));
    expect(text).toBe("半句");
    expect(chunks.some((c) => c.type === "done")).toBe(false);
    expect(error).toMatchObject({ code: "network" });
    expect(bodies).toHaveLength(1);
  });

  it("times out when only keep-alive comments arrive", async () => {
    const { provider } = await setup(
      [
        async (res) => {
          sseHead(res);
          while (!res.destroyed) {
            res.write(": keep-alive\n\n");
            await sleep(20);
          }
        },
      ],
      { timeoutMs: 150, maxRetries: 0 },
    );
    expect((await collect(provider.stream(ask))).error).toMatchObject({ code: "timeout" });
  });

  it("does not time out while chunks keep arriving", async () => {
    const { provider } = await setup(
      [
        async (res) => {
          sseHead(res);
          for (let i = 0; i < 6; i++) {
            res.write(event({ content: String(i) }));
            await sleep(60);
          }
          res.end(ending);
        },
      ],
      { timeoutMs: 200, maxRetries: 0 },
    );
    const { text, error } = await collect(provider.stream(ask));
    expect(error).toBeUndefined();
    expect(text).toBe("012345");
  });

  it("closes the upstream connection when the caller aborts", async () => {
    const closed = vi.fn();
    const { provider } = await setup([
      (res) => {
        res.on("close", closed);
        sseHead(res).write(event({ content: "a" }));
      },
    ]);
    const controller = new AbortController();
    let error: unknown;
    try {
      for await (const chunk of provider.stream({ ...ask, signal: controller.signal })) {
        if (chunk.type === "text") controller.abort();
      }
    } catch (err) {
      error = err;
    }
    expect(error).toMatchObject({ code: "aborted" });
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  });
});
