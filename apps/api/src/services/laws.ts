import { IndexNotReadyError, toSource, type Retriever } from "@pla/core/retrieval";
import { LAW_SEARCH_LIMITS, type ApiError, type LawSearchQuery, type LawSearchResult } from "@pla/shared";

export type LawSearchOutcome = { ok: true; result: LawSearchResult } | { ok: false; status: 429 | 503; error: ApiError };

export interface LawService {
  search(address: string, query: LawSearchQuery): Promise<LawSearchOutcome>;
}

export interface LawServiceOptions {
  /** 每个地址每分钟的检索次数。每次检索都可能调用向量服务。 */
  perMinute?: number;
  clock?: () => number;
}

const MINUTE = 60_000;

/** 供想自己查看法律原文的人检索法条。不调用模型，所以每次检索不产生费用。 */
export function createLawService(
  retriever: Retriever,
  today: () => string,
  { perMinute = 30, clock = () => Date.now() }: LawServiceOptions = {},
): LawService {
  // 保存在内存中：重启会清零，对这么短的限制来说可以接受。
  const windows = new Map<string, { start: number; count: number }>();

  /** 固定窗口限流：窗口过期就重新开始计数。 */
  function admit(address: string): boolean {
    const now = clock();
    const current = windows.get(address);
    if (!current || now - current.start >= MINUTE) {
      // 在这里清理过期的窗口，避免 Map 无限增长。
      if (windows.size > 10_000) for (const [key, w] of windows) if (now - w.start >= MINUTE) windows.delete(key);
      windows.set(address, { start: now, count: 1 });
      return true;
    }
    current.count++;
    return current.count <= perMinute;
  }

  return {
    async search(address, { q, asOf = today() }) {
      if (!admit(address)) return { ok: false, status: 429, error: { code: "rate_limited", message: "检索太频繁，请稍后再试。" } };
      try {
        const { evidence, degraded } = await retriever.search({ query: q, asOf, limit: LAW_SEARCH_LIMITS.results });
        return {
          ok: true,
          result: {
            asOf,
            degraded,
            articles: evidence.map((e) => ({ ...toSource(e), inForce: e.inForce, cited: e.match.cited })),
          },
        };
      } catch (err) {
        if (err instanceof IndexNotReadyError) {
          return { ok: false, status: 503, error: { code: "search_unavailable", message: "法条索引正在更新，请稍后再试。" } };
        }
        throw err;
      }
    },
  };
}
