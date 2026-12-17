/** 召回率：应该检索到的 id 中，有多少出现在前 `k` 个结果里。 */
export function recallAtK(expected: readonly string[], results: readonly string[], k: number): number {
  if (expected.length === 0) throw new Error("A query without expected results cannot be scored");
  const top = new Set(results.slice(0, k));
  return expected.filter((id) => top.has(id)).length / expected.length;
}

/** 倒数排名：前 `k` 个结果中，第一个正确结果名次的倒数；没有则为 0。 */
export function reciprocalRank(expected: readonly string[], results: readonly string[], k: number): number {
  const index = results.slice(0, k).findIndex((id) => expected.includes(id));
  return index < 0 ? 0 : 1 / (index + 1);
}

/** 成功率的 95% 置信区间（Wilson 区间）。与简单公式不同，样本很少时依然可靠。 */
export function wilsonInterval(successes: number, total: number): [low: number, high: number] {
  if (total === 0) throw new Error("An interval needs at least one trial");
  const z = 1.96;
  const rate = successes / total;
  const scale = 1 + z ** 2 / total;
  const center = (rate + z ** 2 / (2 * total)) / scale;
  const margin = (z / scale) * Math.sqrt((rate * (1 - rate)) / total + z ** 2 / (4 * total ** 2));
  return [Math.max(0, center - margin), Math.min(1, center + margin)];
}

/** 最近秩百分位数；`share` 在 0 到 1 之间。 */
export function percentile(values: readonly number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
}

/** 平均值；空数组返回 0。 */
export function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;
}
