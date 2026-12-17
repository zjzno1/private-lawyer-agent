import type { Usage } from "./types";

/** 合并两次调用的用量。只要有一方费用未知，总费用就是未知（null），不能当作 0。 */
export function addUsage(a: Usage, b: Usage): Usage {
  return {
    model: b.model,
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    estimatedCostUsd:
      a.estimatedCostUsd === null || b.estimatedCostUsd === null ? null : a.estimatedCostUsd + b.estimatedCostUsd,
    latencyMs: a.latencyMs + b.latencyMs,
    attempts: a.attempts + b.attempts,
  };
}
