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

export function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;
}
