import type { LLMCallSpan, NodeSpan } from "@pla/shared";
import { describe, expect, it } from "vitest";
import { summarizeRuns } from "../src/runs-report";
import { pickRuns, renderTraceHtml, type TracedRun } from "../src/trace-html";

const call = (overrides: Partial<LLMCallSpan> = {}): LLMCallSpan => ({
  tier: "main",
  thinking: "low",
  model: "deepseek-flash",
  startMs: 1_000,
  durationMs: 8_000,
  inputTokens: 1_000,
  cachedInputTokens: 0,
  outputTokens: 100,
  reasoningTokens: 50,
  costUsd: 0.002,
  attempts: 1,
  finishReason: "stop",
  error: null,
  ...overrides,
});
const span = (overrides: Partial<NodeSpan> = {}): NodeSpan => ({
  name: "analyze",
  startMs: 1_000,
  durationMs: 8_000,
  error: null,
  detail: { articles: 12 },
  calls: [call()],
  ...overrides,
});

let n = 0;
const run = (overrides: Partial<TracedRun> = {}): TracedRun => ({
  id: `run-${++n}`,
  createdAt: new Date(Date.UTC(2026, 11, 15, 8, n)),
  agentVersion: "aaa",
  outcome: "research",
  errorCode: null,
  latencyMs: 10_000,
  inputTokens: 1_000,
  cachedInputTokens: 0,
  costUsd: 0.002,
  spans: [span({ name: "understand", startMs: 0, durationMs: 1_000, calls: [call({ startMs: 0, durationMs: 900 })] }), span()],
  ...overrides,
});

describe("pickRuns", () => {
  it("takes every failure, newest first, then the slowest answers", () => {
    const runs = [
      run({ id: "fast", latencyMs: 1_000 }),
      run({ id: "old-error", outcome: "error" }),
      run({ id: "slow", latencyMs: 90_000 }),
      run({ id: "new-error", outcome: "error" }),
      run({ id: "medium", latencyMs: 20_000 }),
    ];
    expect(pickRuns(runs, 2).map((r) => r.id)).toEqual(["new-error", "old-error", "slow", "medium"]);
    expect(pickRuns(runs, 0).map((r) => r.id)).toEqual(["new-error", "old-error"]);
  });
});

describe("renderTraceHtml", () => {
  it("draws each node and call on the time axis of the run", () => {
    const html = renderTraceHtml(summarizeRuns([run()]), [run({ id: "r1" })]);
    expect(html).toContain("r1");
    // analyze starts at 1 s of 10 s and lasts 8 s.
    expect(html).toContain('class="node" style="left:10.00%;width:80.00%"');
    expect(html).toContain("articles=12");
    expect(html).toContain("reasoning 50");
  });

  it("marks failed and cut-off calls", () => {
    const failed = run({
      outcome: "error",
      errorCode: "timeout",
      spans: [span({ error: "timeout", calls: [call({ error: "timeout", costUsd: null }), call({ finishReason: "length" })] })],
    });
    const html = renderTraceHtml(summarizeRuns([failed]), [failed]);
    expect(html).toContain('class="run error"');
    expect(html).toContain('class="node failed"');
    expect(html).toContain('class="call failed"');
    expect(html).toContain('class="call cut"');
    expect(html).toContain("OUTPUT CUT OFF");
  });

  it("escapes what comes from the database", () => {
    const odd = run({ agentVersion: "<script>alert(1)</script>", spans: [span({ detail: { note: '"><img src=x>' } })] });
    const html = renderTraceHtml(summarizeRuns([odd]), [odd]);
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("says so when there is nothing to draw", () => {
    expect(renderTraceHtml(summarizeRuns([]), [])).toContain("No runs.");
  });
});
