/**
 * What one answer cost and where the time went. Metadata only: questions, answers and search queries may
 * contain personal information, so none of them is ever part of a trace.
 */

export type NodeName = "understand" | "search" | "analyze" | "verify";

/** One model request, including its retries. */
export interface LLMCallSpan {
  tier: "main" | "fast";
  thinking: "off" | "low" | "high" | "max";
  /** The model the vendor reported; null if the call failed before any response. */
  model: string | null;
  /** Milliseconds since the run started. */
  startMs: number;
  durationMs: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  /** Null when the model is missing from the price table or the call failed. */
  costUsd: number | null;
  /** HTTP attempts, so `attempts - 1` retries. */
  attempts: number;
  /** "length" means the output was cut off. Null if the call failed. */
  finishReason: "stop" | "length" | "content_filter" | null;
  /** Error code if the call failed, e.g. "rate_limit" or "timeout". */
  error: string | null;
}

/** Counts and labels that explain a node, never text derived from the conversation. */
export type SpanDetail = Record<string, number | boolean | string>;

export interface NodeSpan {
  name: NodeName;
  startMs: number;
  durationMs: number;
  error: string | null;
  detail: SpanDetail;
  calls: LLMCallSpan[];
}

/** How a run ended: an answer kind, or why there is none. */
export type RunOutcome = "research" | "clarification" | "notice" | "error" | "aborted";

export interface TraceTotals {
  llmCalls: number;
  attempts: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  /** Null if any call has no price. */
  costUsd: number | null;
}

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
    // A failed call has no usage, so it says nothing about the price. Only a missing price makes the sum unknown.
    costUsd: calls.some((c) => c.costUsd === null && c.error === null) ? null : sum((c) => c.costUsd ?? 0),
  };
}
