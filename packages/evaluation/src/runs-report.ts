import type { StoredRun } from "@pla/db";
import type { NodeName, RunOutcome } from "@pla/shared";

/** 生成报告所需的字段。 */
export type RunRow = Pick<
  StoredRun,
  "createdAt" | "agentVersion" | "outcome" | "errorCode" | "latencyMs" | "inputTokens" | "cachedInputTokens" | "costUsd" | "spans"
>;

/** 一组数值的分布。 */
export interface Spread {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

export interface OutcomeRow extends Spread {
  outcome: RunOutcome;
  /** 有价格的运行的平均费用。 */
  avgCostUsd: number | null;
}

export interface NodeRow extends Spread {
  name: NodeName;
  llmCalls: number;
  /** 没有价格的调用按 0 计算。 */
  costUsd: number;
  /** 占全部节点费用的比例，所以各节点相加为 1。 */
  costShare: number;
  failed: number;
}

export interface VersionRow {
  version: string;
  runs: number;
  first: Date;
  last: Date;
  /** 没有得到回答的运行：出错或被取消。 */
  unanswered: number;
  avgCostUsd: number | null;
  p50LatencyMs: number;
}

export interface RunsSummary {
  runs: number;
  first: Date | null;
  last: Date | null;
  /** 按结束方式统计延迟和费用；不同类型的回答经过的步骤差别很大。 */
  outcomes: OutcomeRow[];
  errors: Record<string, number>;
  costUsd: number;
  /** 使用了价格表中没有的模型的运行，不计入费用。 */
  unpriced: number;
  /** 命中缓存的输入 token 占全部输入 token 的比例。 */
  cacheHitRate: number;
  llmCalls: number;
  /** 所有调用中，除第一次之外的 HTTP 请求次数。 */
  retries: number;
  /** 输出被截断的调用次数。 */
  truncated: number;
  failedCalls: number;
  nodes: NodeRow[];
  versions: VersionRow[];
}

/** 最近秩百分位数，输入必须已按升序排列。 */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

/** 计算数量、p50、p95 和最大值。 */
function spread(values: number[]): Spread {
  const sorted = [...values].sort((a, b) => a - b);
  return { count: sorted.length, p50: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), max: sorted.at(-1) ?? 0 };
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const average = (values: number[]): number | null => (values.length ? sum(values) / values.length : null);
// 只取有价格的运行的费用。
const priced = (runs: readonly RunRow[]) => runs.flatMap((r) => (r.costUsd === null ? [] : [r.costUsd]));

/** 按 key 分组，保持原有顺序。 */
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

/** `runs` 按时间从早到晚排列，与存储接口返回的顺序一致。 */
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
  // 不使用 `costUsd`：它排除了没有价格的运行，而节点统计包含其中有价格的调用。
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

// 以下是格式化函数：秒、美分、百分比和时间。
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const cents = (usd: number | null) => (usd === null ? "-" : `${(usd * 100).toFixed(3)}¢`);
const percent = (x: number) => `${(x * 100).toFixed(1)}%`;
const minute = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

/** 把数据排成对齐的文本表格，第一列左对齐，其余右对齐。 */
function table(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join("  ");
  return [line(header), ...rows.map(line)].join("\n");
}

/** 把汇总结果格式化为终端中显示的文本报告。 */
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
