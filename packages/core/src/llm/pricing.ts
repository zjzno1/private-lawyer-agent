/** 高峰时段每一百万 token 的美元价格。 */
interface Price {
  cachedInput: number;
  input: number;
  output: number;
}

/**
 * 来源：https://api-docs.deepseek.com/quick_start/pricing （2026-12-11 核对）。价格会变动；计算结果只是估算，
 * 以厂商控制台为准。
 */
const PEAK_PRICES: Record<string, Price> = {
  "deepseek-flash": { cachedInput: 0.006, input: 0.3, output: 1.2 },
  "deepseek-v4-pro": { cachedInput: 0.044, input: 1.32, output: 3.96 },
};

// 非高峰时段的折扣。
const OFF_PEAK_FACTOR = 0.5;

/**
 * 高峰时段为 UTC 周一至周五 01:00-04:00 和 06:00-10:00。中国的法定节假日也算非高峰，但这里没有处理，
 * 所以那几天的估算只会偏高，不会偏低。
 */
export function isPeak(at: Date): boolean {
  const day = at.getUTCDay();
  if (day === 0 || day === 6) return false;
  const hour = at.getUTCHours();
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
}

/** 估算一次调用的费用。价格表中没有该模型时返回 null，而不是 0，避免误以为免费。 */
export function estimateCostUsd(
  model: string,
  tokens: { inputTokens: number; cachedInputTokens: number; outputTokens: number },
  at: Date,
): number | null {
  const price = PEAK_PRICES[model];
  if (!price) return null;
  // 命中缓存的输入单价低得多，所以分开计算。
  const uncached = Math.max(0, tokens.inputTokens - tokens.cachedInputTokens);
  const peakCost =
    (uncached * price.input + tokens.cachedInputTokens * price.cachedInput + tokens.outputTokens * price.output) /
    1_000_000;
  return isPeak(at) ? peakCost : peakCost * OFF_PEAK_FACTOR;
}
