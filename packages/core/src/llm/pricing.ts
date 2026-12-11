/** USD per one million tokens at peak rates. */
interface Price {
  cachedInput: number;
  input: number;
  output: number;
}

/**
 * Source: https://api-docs.deepseek.com/quick_start/pricing (checked 2026-12-11).
 * Prices change; treat the result as an estimate and the vendor console as the truth.
 */
const PEAK_PRICES: Record<string, Price> = {
  "deepseek-flash": { cachedInput: 0.006, input: 0.3, output: 1.2 },
  "deepseek-v4-pro": { cachedInput: 0.044, input: 1.32, output: 3.96 },
};

const OFF_PEAK_FACTOR = 0.5;

/**
 * Peak hours are 01:00-04:00 and 06:00-10:00 UTC, Monday to Friday. Chinese public holidays are
 * off-peak too but are not modelled, so the estimate on those days is too high, never too low.
 */
export function isPeak(at: Date): boolean {
  const day = at.getUTCDay();
  if (day === 0 || day === 6) return false;
  const hour = at.getUTCHours();
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
}

export function estimateCostUsd(
  model: string,
  tokens: { inputTokens: number; cachedInputTokens: number; outputTokens: number },
  at: Date,
): number | null {
  const price = PEAK_PRICES[model];
  if (!price) return null;
  const uncached = Math.max(0, tokens.inputTokens - tokens.cachedInputTokens);
  const peakCost =
    (uncached * price.input + tokens.cachedInputTokens * price.cachedInput + tokens.outputTokens * price.output) /
    1_000_000;
  return isPeak(at) ? peakCost : peakCost * OFF_PEAK_FACTOR;
}
