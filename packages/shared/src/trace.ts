/**
 * 一次回答花了多少钱、时间花在哪里。只有元数据：问题、回答和检索语句可能包含个人信息，
 * 所以都不会出现在追踪记录中。
 */

export type NodeName = "understand" | "search" | "analyze" | "verify";

/** 一次模型请求，包含它的重试。 */
export interface LLMCallSpan {
  tier: "main" | "fast";
  thinking: "off" | "low" | "high" | "max";
  /** 厂商返回的模型名称；还没收到响应就失败时为 null。 */
  model: string | null;
  /** 距离运行开始的毫秒数。 */
  startMs: number;
  durationMs: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  /** 价格表中没有该模型，或者调用失败时为 null。 */
  costUsd: number | null;
  /** HTTP 请求次数，所以重试了 `attempts - 1` 次。 */
  attempts: number;
  /** "length" 表示输出被截断。调用失败时为 null。 */
  finishReason: "stop" | "length" | "content_filter" | null;
  /** 调用失败时的错误代码，例如 "rate_limit" 或 "timeout"。 */
  error: string | null;
}

/** 说明节点情况的计数和标签，绝不包含来自对话的文字。 */
export type SpanDetail = Record<string, number | boolean | string>;

/** 状态图中一个节点的执行记录。 */
export interface NodeSpan {
  name: NodeName;
  startMs: number;
  durationMs: number;
  error: string | null;
  detail: SpanDetail;
  calls: LLMCallSpan[];
}

/** 运行的结果：回答的种类，或者没有回答的原因。 */
export type RunOutcome = "research" | "clarification" | "notice" | "error" | "aborted";

/** 整次运行的合计。 */
export interface TraceTotals {
  llmCalls: number;
  attempts: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  /** 只要有一次调用没有价格，就为 null。 */
  costUsd: number | null;
}

/** 把所有节点中的模型调用加总。 */
export function traceTotals(spans: readonly NodeSpan[]): TraceTotals {
  const calls = spans.flatMap((s) => s.calls);
  const sum = (pick: (c: LLMCallSpan) => number) => calls.reduce((n, c) => n + pick(c), 0);
  return {
    llmCalls: calls.length,
    attempts: sum((c) => c.attempts),
    inputTokens: sum((c) => c.inputTokens),
    cachedInputTokens: sum((c) => c.cachedInputTokens),
    outputTokens: sum((c) => c.outputTokens),
    reasoningTokens: sum((c) => c.reasoningTokens),
    // 失败的调用没有用量，说明不了价格问题。只有成功的调用缺少价格时，总费用才是未知的。
    costUsd: calls.some((c) => c.costUsd === null && c.error === null) ? null : sum((c) => c.costUsd ?? 0),
  };
}
