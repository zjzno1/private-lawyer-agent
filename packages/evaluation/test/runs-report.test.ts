import type { LLMCallSpan, NodeSpan } from "@pla/shared";
import { describe, expect, it } from "vitest";
import { formatRunsReport, percentile, summarizeRuns, type RunRow } from "../src/runs-report";

const call = (overrides: Partial<LLMCallSpan> = {}): LLMCallSpan => ({
  tier: "main",
  thinking: "low",
  model: "deepseek-flash",
  startMs: 0,
  durationMs: 1_000,
  inputTokens: 1_000,
  cachedInputTokens: 0,
  outputTokens: 100,
  reasoningTokens: 0,
  costUsd: 0.001,
  attempts: 1,
  finishReason: "stop",
  error: null,
  ...overrides,
});
const span = (name: NodeSpan["name"], durationMs: number, calls: LLMCallSpan[] = [], error: string | null = null): NodeSpan => ({
  name,
  startMs: 0,
  durationMs,
  error,
  detail: {},
  calls,
});

let minute = 0;
const run = (overrides: Partial<RunRow> = {}): RunRow => ({
  createdAt: new Date(Date.UTC(2026, 11, 14, 8, minute++)),
  agentVersion: "aaa",
  outcome: "research",
  errorCode: null,
  latencyMs: 10_000,
  inputTokens: 2_000,
  cachedInputTokens: 500,
  costUsd: 0.003,
  spans: [
    span("understand", 1_000, [call({ tier: "fast", thinking: "off", costUsd: 0.001 })]),
    span("search", 300),
    span("analyze", 8_000, [call({ costUsd: 0.002 })]),
    span("verify", 2),
  ],
  ...overrides,
});

describe("percentile", () => {
  it("takes the nearest rank", () => {
    const sorted = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(sorted, 0.5)).toBe(10);
    expect(percentile(sorted, 0.95)).toBe(19);
    expect(percentile([7], 0.95)).toBe(7);
    expect(percentile([], 0.5)).toBe(0);
  });
});

describe("run summary", () => {
  it("splits latency and cost by how the runs ended", () => {
    const s = summarizeRuns([
      run({ latencyMs: 8_000 }),
      run({ latencyMs: 20_000 }),
      run({ outcome: "notice", latencyMs: 900, costUsd: 0.0001, spans: [span("understand", 900, [call({ costUsd: 0.0001 })])] }),
    ]);
    expect(s.outcomes).toEqual([
      { outcome: "research", count: 2, p50: 8_000, p95: 20_000, max: 20_000, avgCostUsd: 0.003 },
      { outcome: "notice", count: 1, p50: 900, p95: 900, max: 900, avgCostUsd: 0.0001 },
    ]);
    expect(s.costUsd).toBeCloseTo(0.0061);
  });

  it("shows which node takes the time and the money", () => {
    const s = summarizeRuns([run(), run()]);
    expect(s.nodes.map((n) => [n.name, n.count, n.p50, n.llmCalls])).toEqual([
      ["understand", 2, 1_000, 2],
      ["search", 2, 300, 0],
      ["analyze", 2, 8_000, 2],
      ["verify", 2, 2, 0],
    ]);
    expect(s.nodes.find((n) => n.name === "analyze")!.costShare).toBeCloseTo(2 / 3);
    expect(s.nodes.find((n) => n.name === "search")!.costShare).toBe(0);
  });

  it("counts a revised answer's second analysis as its own span", () => {
    const revised = run({ spans: [...run().spans, span("analyze", 6_000, [call()]), span("verify", 1)] });
    expect(summarizeRuns([revised]).nodes.find((n) => n.name === "analyze")).toMatchObject({ count: 2, p50: 6_000, max: 8_000 });
  });

  it("counts retries, cut-off output, failed calls and errors", () => {
    const s = summarizeRuns([
      run({ spans: [span("analyze", 9_000, [call({ attempts: 3 }), call({ finishReason: "length" })])] }),
      run({ outcome: "error", errorCode: "rate_limit", costUsd: 0, spans: [span("understand", 50, [call({ error: "rate_limit", costUsd: null }) ], "rate_limit")] }),
      run({ outcome: "error", errorCode: "rate_limit", costUsd: 0, spans: [] }),
      run({ outcome: "aborted", costUsd: 0.001, spans: [] }),
    ]);
    expect(s).toMatchObject({ llmCalls: 3, retries: 2, truncated: 1, failedCalls: 1, errors: { rate_limit: 2 } });
    expect(s.nodes.find((n) => n.name === "understand")!.failed).toBe(1);
  });

  it("computes the cache hit rate over all prompt tokens", () => {
    const s = summarizeRuns([run({ inputTokens: 1_000, cachedInputTokens: 0 }), run({ inputTokens: 3_000, cachedInputTokens: 2_000 })]);
    expect(s.cacheHitRate).toBe(0.5);
  });

  it("leaves runs without a price out of the cost and says how many", () => {
    const s = summarizeRuns([run(), run({ costUsd: null })]);
    expect(s).toMatchObject({ costUsd: 0.003, unpriced: 1 });
    expect(s.outcomes[0]!.avgCostUsd).toBe(0.003);
  });

  it("compares agent versions", () => {
    const s = summarizeRuns([run({ agentVersion: "old" }), run({ agentVersion: "new", outcome: "error" }), run({ agentVersion: "new" })]);
    expect(s.versions.map((v) => [v.version, v.runs, v.unanswered])).toEqual([
      ["old", 1, 0],
      ["new", 2, 1],
    ]);
  });

  it("handles a period without runs", () => {
    const s = summarizeRuns([]);
    expect(s).toMatchObject({ runs: 0, first: null, costUsd: 0, cacheHitRate: 0, nodes: [], versions: [] });
    expect(formatRunsReport(s)).toBe("No runs in this period.");
  });
});

describe("run report", () => {
  it("prints the totals and one table each for outcomes, nodes and versions", () => {
    const text = formatRunsReport(summarizeRuns([run(), run({ outcome: "error", errorCode: "timeout", costUsd: null })]));
    expect(text).toContain("2 runs, 2026-12-14");
    expect(text).toContain("(1 runs without a price left out)");
    expect(text).toContain("errors: timeout 1");
    expect(text).toMatch(/^research\s+1\s+10\.0s/m);
    // The run without a price is left out of the total cost, but the shares still add up to 100%.
    expect(text).toMatch(/^analyze\s+2\s+8\.0s\s+8\.0s\s+8\.0s\s+2\s+66\.7%/m);
    expect(text).toMatch(/^understand\s+2\s+1\.0s\s+1\.0s\s+1\.0s\s+2\s+33\.3%/m);
    expect(text).toMatch(/^aaa\s+2\s+1\s/m);
  });
});
