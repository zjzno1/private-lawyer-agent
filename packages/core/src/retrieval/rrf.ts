/** 一条融合结果。 */
export interface FusedResult {
  id: string;
  score: number;
  /** 在每个输入列表中的名次，从 1 开始；列表中没有该 id 时为 undefined。 */
  ranks: (number | undefined)[];
}

/**
 * 倒数排名融合（RRF）：score(d) = Σ 1 / (k + rank(d))。只使用名次，因为不同检索方法的分数（BM25、余弦相似度）
 * 量纲不同，不能直接相加。`k` 越大，排在最前面的优势越小；60 是原论文使用的值。
 */
export function reciprocalRankFusion(lists: readonly (readonly string[])[], k = 60): FusedResult[] {
  const results = new Map<string, FusedResult>();
  lists.forEach((list, listIndex) => {
    list.forEach((id, index) => {
      const result = results.get(id) ?? { id, score: 0, ranks: lists.map(() => undefined) };
      results.set(id, result);
      // 同一个列表中重复的 id 只计算一次，取最好的名次。
      if (result.ranks[listIndex] !== undefined) return;
      result.ranks[listIndex] = index + 1;
      result.score += 1 / (k + index + 1);
    });
  });
  // 分数相同时按 id 排序，保证同一个查询每次的顺序都一样。
  return [...results.values()].sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
}
