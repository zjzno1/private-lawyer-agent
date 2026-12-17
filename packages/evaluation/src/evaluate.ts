import type { RetrievalCase } from "./dataset";
import { mean, percentile, recallAtK, reciprocalRank } from "./metrics";

/** 检索评测报告：召回率、MRR、延迟，以及漏掉的条文。 */
export interface RetrievalReport {
  cases: number;
  recallAt5: number;
  recallAt10: number;
  mrrAt10: number;
  p95Ms: number;
  misses: { id: string; query: string; missing: string[] }[];
}

/** 返回条文 id，最相关的在前。结果降级时必须抛出异常，不能照样返回。 */
export type Search = (testCase: RetrievalCase) => Promise<string[]>;

/** 逐条运行用例（不并行，以免影响延迟数据），再汇总指标。 */
export async function evaluateRetrieval(search: Search, cases: RetrievalCase[]): Promise<RetrievalReport> {
  const rows = [];
  for (const c of cases) {
    const startedAt = performance.now();
    const ids = (await search(c)).slice(0, 10);
    rows.push({ case: c, ids, ms: performance.now() - startedAt });
  }

  return {
    cases: rows.length,
    recallAt5: mean(rows.map((r) => recallAtK(r.case.expected, r.ids, 5))),
    recallAt10: mean(rows.map((r) => recallAtK(r.case.expected, r.ids, 10))),
    mrrAt10: mean(rows.map((r) => reciprocalRank(r.case.expected, r.ids, 10))),
    p95Ms: percentile(rows.map((r) => r.ms), 0.95),
    misses: rows.flatMap((r) => {
      const missing = r.case.expected.filter((id) => !r.ids.includes(id));
      return missing.length > 0 ? [{ id: r.case.id, query: r.case.query, missing }] : [];
    }),
  };
}

/** 只用关键词检索得到的数字，绝不能当作完整流程的结果。 */
export function idsOf(result: { evidence: { id: string }[]; degraded: boolean }): string[] {
  if (result.degraded) throw new Error("The embedding service failed during the evaluation");
  return result.evidence.map((e) => e.id);
}
