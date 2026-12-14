import type { StoredRun } from "@pla/db";
import type { NodeName, RunOutcome } from "@pla/shared";

export type RunRow = Pick<
  StoredRun,
  "createdAt" | "agentVersion" | "outcome" | "errorCode" | "latencyMs" | "inputTokens" | "cachedInputTokens" | "costUsd" | "spans"
>;

export interface Spread {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

export interface OutcomeRow extends Spread {
  outcome: RunOutcome;
  /** Average over the priced runs. */
  avgCostUsd: number | null;
}

export interface NodeRow extends Spread {
  name: NodeName;
  llmCalls: number;
  /** Calls without a price count as zero. */
  costUsd: number;
  /** Part of the cost of all nodes, so the shares add up to one. */
  costShare: number;
  failed: number;
}

export interface VersionRow {
  version: string;
  runs: number;
  first: Date;
  last: Date;
  /** Runs without an answer: errors and cancellations. */
  unanswered: number;
  avgCostUsd: number | null;
  p50LatencyMs: number;
}

export interface RunsSummary {
  runs: number;
  first: Date | null;
  last: Date | null;
  /** Latency and cost per way a run ended; answers of different kinds take very different paths. */
  outcomes: OutcomeRow[];
  errors: Record<string, number>;
  costUsd: number;
  /** Runs with a model that is missing from the price table; left out of the cost. */
  unpriced: number;
  /** Cached prompt tokens out of all prompt tokens. */
  cacheHitRate: number;
  llmCalls: number;
  /** HTTP attempts beyond the first, over all calls. */
  retries: number;
  /** Calls whose output was cut off. */
  truncated: number;
  failedCalls: number;
  nodes: NodeRow[];
  versions: VersionRow[];
}

/** Nearest-rank percentile of numbers sorted in ascending order. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

function spread(values: number[]): Spread {
  const sorted = [...values].sort((a, b) => a - b);
  return { count: sorted.length, p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), max: sorted.at(-1) ?? 0 };
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const average = (values: number[]): number | null => (values.length ? sum(values) / values.length : null);
const priced = (runs: readonly RunRow[]) => runs.flatMap((r) => (r.costUsd === null ? [] : [r.costUsd]));

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    groups.set(k, [...(groups.get(k) ?? []), item]);
  }
  return groups;
}

const OUTCOME_ORDER: RunOutcome[] = ["research", "clarification", "notice", "error", "aborted"];
const NODE_ORDER: NodeName[] = ["understand", "search", "analyze", "verify"];

/** `runs` oldest first, as the store lists them. */
export function summarizeRuns(runs: readonly RunRow[]): RunsSummary {
  const costUsd = sum(priced(runs));
  const calls = runs.flatMap((r) => r.spans.flatMap((s) => s.calls));
  const input = sum(runs.map((r) => r.inputTokens));
  const cached = sum(runs.map((r) => r.cachedInputTokens));

  const byOutcome = groupBy(runs, (r) => r.outcome);
  const outcomes = OUTCOME_ORDER.flatMap((outcome) => {
    const group = byOutcome.get(outcome);
    return group ? [{ outcome, ...spread(group.map((r) => r.latencyMs)), avgCostUsd: average(priced(group)) }] : [];
  });

  const byNode = groupBy(
    runs.flatMap((r) => r.spans),
    (s) => s.name,
  );
  // Not `costUsd`: that leaves out runs without a price, while the nodes include their priced calls.
  const nodeTotal = sum(calls.map((c) => c.costUsd ?? 0));
  const nodes = NODE_ORDER.flatMap((name) => {
    const group = byNode.get(name);
    if (!group) return [];
    const nodeCalls = group.flatMap((s) => s.calls);
    const nodeCost = sum(nodeCalls.map((c) => c.costUsd ?? 0));
    return [
      {
        name,
        ...spread(group.map((s) => s.durationMs)),
        llmCalls: nodeCalls.length,
        costUsd: nodeCost,
        costShare: nodeTotal > 0 ? nodeCost / nodeTotal : 0,
        failed: group.filter((s) => s.error !== null).length,
      },
    ];
  });

  const versions = [...groupBy(runs, (r) => r.agentVersion)].map(([version, group]) => ({
    version,
    runs: group.length,
    first: group[0]!.createdAt,
    last: group.at(-1)!.createdAt,
    unanswered: group.filter((r) => r.outcome === "error" || r.outcome === "aborted").length,
    avgCostUsd: average(priced(group)),
    p50LatencyMs: spread(group.map((r) => r.latencyMs)).p50,
  }));

  const errors: Record<string, number> = {};
  for (const r of runs) if (r.errorCode) errors[r.errorCode] = (errors[r.errorCode] ?? 0) + 1;

  return {
    runs: runs.length,
    first: runs[0]?.createdAt ?? null,
    last: runs.at(-1)?.createdAt ?? null,
    outcomes,
    errors,
    costUsd,
    unpriced: runs.length - priced(runs).length,
    cacheHitRate: input > 0 ? cached / input : 0,
    llmCalls: calls.length,
    retries: sum(calls.map((c) => c.attempts - 1)),
    truncated: calls.filter((c) => c.finishReason === "length").length,
    failedCalls: calls.filter((c) => c.error !== null).length,
    nodes,
    versions,
  };
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const cents = (usd: number | null) => (usd === null ? "-" : `${(usd * 100).toFixed(3)}¢`);
const percent = (x: number) => `${(x * 100).toFixed(1)}%`;
const minute = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

function table(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join("  ");
  return [line(header), ...rows.map(line)].join("\n");
}

export function formatRunsReport(s: RunsSummary): string {
  if (s.runs === 0) return "No runs in this period.";
  const errors = Object.entries(s.errors)
    .sort((a, b) => b[1] - a[1])
    .map(([code, n]) => `${code} ${n}`)
    .join(", ");
  const unpriced = s.unpriced ? ` (${s.unpriced} runs without a price left out)` : "";
  return [
    `${s.runs} runs, ${minute(s.first!)} to ${minute(s.last!)} UTC`,
    `cost $${s.costUsd.toFixed(4)}${unpriced}, cache hit ${percent(s.cacheHitRate)}`,
    `model calls ${s.llmCalls}, retries ${s.retries}, cut off ${s.truncated}, failed ${s.failedCalls}`,
    ...(errors ? [`errors: ${errors}`] : []),
    "",
    table(
      ["outcome", "runs", "p50", "p95", "max", "avg cost"],
      s.outcomes.map((o) => [o.outcome, `${o.count}`, seconds(o.p50), seconds(o.p95), seconds(o.max), cents(o.avgCostUsd)]),
    ),
    "",
    table(
      ["node", "spans", "p50", "p95", "max", "calls", "cost share", "failed"],
      s.nodes.map((n) => [
        n.name,
        `${n.count}`,
        seconds(n.p50),
        seconds(n.p95),
        seconds(n.max),
        `${n.llmCalls}`,
        percent(n.costShare),
        `${n.failed}`,
      ]),
    ),
    "",
    table(
      ["version", "runs", "unanswered", "p50", "avg cost", "first", "last"],
      s.versions.map((v) => [
        v.version,
        `${v.runs}`,
        `${v.unanswered}`,
        seconds(v.p50LatencyMs),
        cents(v.avgCostUsd),
        minute(v.first),
        minute(v.last),
      ]),
    ),
  ].join("\n");
}
