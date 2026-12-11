/** Share of the expected ids that appear among the first `k` results. */
export function recallAtK(expected: readonly string[], results: readonly string[], k: number): number {
  if (expected.length === 0) throw new Error("A query without expected results cannot be scored");
  const top = new Set(results.slice(0, k));
  return expected.filter((id) => top.has(id)).length / expected.length;
}

/** 1 / rank of the first expected result within the first `k`, or 0 if there is none. */
export function reciprocalRank(expected: readonly string[], results: readonly string[], k: number): number {
  const index = results.slice(0, k).findIndex((id) => expected.includes(id));
  return index < 0 ? 0 : 1 / (index + 1);
}

/** 95% confidence interval of a success rate. Unlike the simple formula it stays sound for small samples. */
export function wilsonInterval(successes: number, total: number): [low: number, high: number] {
  if (total === 0) throw new Error("An interval needs at least one trial");
  const z = 1.96;
  const rate = successes / total;
  const scale = 1 + z ** 2 / total;
  const center = (rate + z ** 2 / (2 * total)) / scale;
  const margin = (z / scale) * Math.sqrt((rate * (1 - rate)) / total + z ** 2 / (4 * total ** 2));
  return [Math.max(0, center - margin), Math.min(1, center + margin)];
}

/** Nearest-rank percentile; `share` is between 0 and 1. */
export function percentile(values: readonly number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
}

export function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;
}
