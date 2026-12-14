import { traceTotals, type NodeSpan } from "@pla/shared";
import { describe, expect, it } from "vitest";
import { errorCode, RunTrace } from "../src/agent/index";
import { FakeProvider, LLMError, type ChatChunk, type LLMProvider } from "../src/llm/index";

/** A clock that moves only when told to. */
function manualClock(start = 1_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => void (now += ms) };
}

const call = (overrides: Partial<NodeSpan["calls"][number]> = {}): NodeSpan["calls"][number] => ({
  tier: "main",
  thinking: "off",
  model: "m",
  startMs: 0,
  durationMs: 1,
  inputTokens: 100,
  cachedInputTokens: 40,
  outputTokens: 10,
  reasoningTokens: 5,
  costUsd: 0.001,
  attempts: 1,
  finishReason: "stop",
  error: null,
  ...overrides,
});
const span = (calls: NodeSpan["calls"]): NodeSpan => ({ name: "analyze", startMs: 0, durationMs: 1, error: null, detail: {}, calls });

describe("run trace", () => {
  it("times each node from the start of the run", () => {
    const clock = manualClock();
    const trace = new RunTrace(clock.now);
    clock.advance(5);
    const understand = trace.begin("understand");
    clock.advance(20);
    understand.end();
    const search = trace.begin("search");
    search.note({ found: 3, degraded: false });
    clock.advance(7);
    search.end();

    expect(trace.spans).toEqual([
      { name: "understand", startMs: 5, durationMs: 20, error: null, detail: {}, calls: [] },
      { name: "search", startMs: 25, durationMs: 7, error: null, detail: { found: 3, degraded: false }, calls: [] },
    ]);
    expect(trace.elapsedMs()).toBe(32);
  });

  it("records the error code of a failed node, never its message", () => {
    const trace = new RunTrace();
    trace.begin("analyze").end(new LLMError("rate_limit", "账户 13800138000 请求过多"));
    trace.begin("verify").end(new TypeError("cannot read 张三的借条"));
    trace.begin("search").end("not an error");
    expect(trace.spans.map((s) => s.error)).toEqual(["rate_limit", "TypeError", "unknown"]);
    expect(JSON.stringify(trace.spans)).not.toMatch(/13800138000|张三/);
  });

  it("records every model call made through the span, with tokens, cost and retries", async () => {
    const clock = manualClock();
    const trace = new RunTrace(clock.now);
    const active = trace.begin("analyze");
    const inner: LLMProvider = {
      chat: async (req) => {
        clock.advance(300);
        const res = await new FakeProvider(["{}"]).chat(req);
        return { ...res, finishReason: "length", usage: { ...res.usage, model: "deepseek-flash", attempts: 2, estimatedCostUsd: 0.002 } };
      },
      stream: () => {
        throw new Error("unused");
      },
    };
    await active.llm(inner).chat({ messages: [], tier: "fast", thinking: "low" });
    active.end();

    expect(trace.spans[0]!.calls).toEqual([
      {
        tier: "fast",
        thinking: "low",
        model: "deepseek-flash",
        startMs: 0,
        durationMs: 300,
        inputTokens: 10,
        cachedInputTokens: 0,
        outputTokens: 2,
        reasoningTokens: 0,
        costUsd: 0.002,
        attempts: 2,
        finishReason: "length",
        error: null,
      },
    ]);
  });

  it("records a failed call and still throws its error", async () => {
    const trace = new RunTrace();
    const llm = trace.begin("understand").llm(new FakeProvider([new LLMError("insufficient_balance", "余额不足")]));
    await expect(llm.chat({ messages: [] })).rejects.toThrow("余额不足");
    expect(trace.spans[0]!.calls).toMatchObject([
      { tier: "main", thinking: "off", model: null, inputTokens: 0, costUsd: null, attempts: 1, finishReason: null, error: "insufficient_balance" },
    ]);
  });

  it("records a streamed call once it is done", async () => {
    const trace = new RunTrace();
    const chunks: ChatChunk[] = [];
    for await (const chunk of trace.begin("analyze").llm(new FakeProvider(["abc"])).stream({ messages: [] })) chunks.push(chunk);
    expect(chunks.at(-1)?.type).toBe("done");
    expect(trace.spans[0]!.calls).toMatchObject([{ outputTokens: 3, finishReason: "stop", error: null }]);
  });

  it("records a stream that fails part way, or that the reader leaves early, as one failed call", async () => {
    const trace = new RunTrace();
    const active = trace.begin("analyze");
    const failing = active.llm(new FakeProvider([{ text: "ab", failAfter: new LLMError("network", "reset") }]));
    await expect(async () => {
      for await (const _ of failing.stream({ messages: [] }));
    }).rejects.toThrow("reset");

    const left = active.llm(new FakeProvider(["abcdef"]));
    for await (const chunk of left.stream({ messages: [] })) if (chunk.type === "text") break;

    expect(trace.spans[0]!.calls.map((c) => c.error)).toEqual(["network", "aborted"]);
  });

  it("maps errors to short codes", () => {
    expect(errorCode(new LLMError("timeout", "x"))).toBe("timeout");
    expect(errorCode(new RangeError("x"))).toBe("RangeError");
    expect(errorCode(42)).toBe("unknown");
  });
});

describe("trace totals", () => {
  it("adds up the calls of all nodes", () => {
    const totals = traceTotals([span([call(), call({ attempts: 3 })]), span([call({ costUsd: 0.002 })])]);
    expect(totals).toEqual({
      llmCalls: 3,
      attempts: 5,
      inputTokens: 300,
      cachedInputTokens: 120,
      outputTokens: 30,
      reasoningTokens: 15,
      costUsd: expect.closeTo(0.004, 10),
    });
  });

  it("has no cost if a model has no price, but ignores failed calls, which have no usage", () => {
    expect(traceTotals([span([call(), call({ costUsd: null })])]).costUsd).toBeNull();
    expect(traceTotals([span([call(), call({ costUsd: null, error: "timeout", inputTokens: 0 })])]).costUsd).toBe(0.001);
  });

  it("is zero for a run without model calls", () => {
    expect(traceTotals([])).toMatchObject({ llmCalls: 0, attempts: 0, costUsd: 0 });
  });
});
