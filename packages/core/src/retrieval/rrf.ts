export interface FusedResult {
  id: string;
  score: number;
  /** One-based rank in each input list; undefined where the list does not contain the id. */
  ranks: (number | undefined)[];
}

/**
 * Reciprocal rank fusion: score(d) = Σ 1 / (k + rank(d)). It uses ranks only, because the scores of
 * different search methods (BM25, cosine) have different scales and cannot be added up.
 * A larger `k` reduces the advantage of the top ranks; 60 is the value from the original paper.
 */
export function reciprocalRankFusion(lists: readonly (readonly string[])[], k = 60): FusedResult[] {
  const results = new Map<string, FusedResult>();
  lists.forEach((list, listIndex) => {
    list.forEach((id, index) => {
      const result = results.get(id) ?? { id, score: 0, ranks: lists.map(() => undefined) };
      results.set(id, result);
      // A repeated id counts once, at its best rank.
      if (result.ranks[listIndex] !== undefined) return;
      result.ranks[listIndex] = index + 1;
      result.score += 1 / (k + index + 1);
    });
  });
  // Ties are broken by id, so the same query always returns the same order.
  return [...results.values()].sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
}
