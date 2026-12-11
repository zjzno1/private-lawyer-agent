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

/** Returns article ids, best first. Must throw rather than return a degraded result. */
export type Search = (testCase: RetrievalCase) => Promise<string[]>;

export async function evaluateRetrieval(search: Search, cases: RetrievalCase[]): Promise<RetrievalReport> {
  const rows = [];
  for (const c of cases) {
    const startedAt = performance.now();
    const ids = (await search(c)).slice(0, 10);
    rows.push({ case: c, ids, ms: performance.now() - startedAt });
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

/** Keyword-only numbers must never be reported as the result of the full pipeline. */
export function idsOf(result: { evidence: { id: string }[]; degraded: boolean }): string[] {
  if (result.degraded) throw new Error("The embedding service failed during the evaluation");
  return result.evidence.map((e) => e.id);
}
