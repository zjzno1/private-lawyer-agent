import type { Retriever } from "@pla/core/retrieval";
import type { RetrievalCase } from "./dataset";
import { mean, recallAtK, reciprocalRank } from "./metrics";

export interface RetrievalReport {
  cases: number;
  recallAt5: number;
  recallAt10: number;
  mrrAt10: number;
  p95Ms: number;
  misses: { id: string; query: string; missing: string[] }[];
}

export async function evaluateRetrieval(retriever: Retriever, cases: RetrievalCase[]): Promise<RetrievalReport> {
  const rows = [];
  for (const c of cases) {
    const startedAt = performance.now();
    const { evidence, degraded } = await retriever.search({ query: c.query, asOf: c.asOf, limit: 10 });
    // Keyword-only numbers must never be reported as the result of the full pipeline.
    if (degraded) throw new Error("The embedding service failed during the evaluation");
    rows.push({ case: c, ids: evidence.map((e) => e.id), ms: performance.now() - startedAt });
  }

  const times = rows.map((r) => r.ms).sort((a, b) => a - b);
  return {
    cases: rows.length,
    recallAt5: mean(rows.map((r) => recallAtK(r.case.expected, r.ids, 5))),
    recallAt10: mean(rows.map((r) => recallAtK(r.case.expected, r.ids, 10))),
    mrrAt10: mean(rows.map((r) => reciprocalRank(r.case.expected, r.ids, 10))),
    p95Ms: times[Math.ceil(times.length * 0.95) - 1] ?? 0,
    misses: rows.flatMap((r) => {
      const missing = r.case.expected.filter((id) => !r.ids.includes(id));
      return missing.length > 0 ? [{ id: r.case.id, query: r.case.query, missing }] : [];
    }),
  };
}
