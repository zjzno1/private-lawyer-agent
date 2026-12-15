import { IndexNotReadyError, toSource, type Retriever } from "@pla/core/retrieval";
import { LAW_SEARCH_LIMITS, type ApiError, type LawSearchQuery, type LawSearchResult } from "@pla/shared";

export type LawSearchOutcome = { ok: true; result: LawSearchResult } | { ok: false; status: 429 | 503; error: ApiError };

export interface LawService {
  search(address: string, query: LawSearchQuery): Promise<LawSearchOutcome>;
}

export interface LawServiceOptions {
  /** Searches per address and minute. Each one may call the embedding service. */
  perMinute?: number;
  clock?: () => number;
}

const MINUTE = 60_000;

/** Statute search for people who want to read the law themselves. No model is involved, so it costs nothing per call. */
export function createLawService(
  retriever: Retriever,
  today: () => string,
  { perMinute = 30, clock = () => Date.now() }: LawServiceOptions = {},
): LawService {
  // Kept in memory: a restart resets the counts, which is acceptable for a limit this short.
  const windows = new Map<string, { start: number; count: number }>();

  function admit(address: string): boolean {
    const now = clock();
    const current = windows.get(address);
    if (!current || now - current.start >= MINUTE) {
      // Old windows are dropped here, so the map cannot grow without bound.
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
