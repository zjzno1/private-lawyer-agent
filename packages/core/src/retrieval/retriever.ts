// 混合检索：关键词检索（BM25）与向量检索并行执行，用 RRF 融合名次，用户点名的条文排在最前。
import { findCitations, type LawName } from "./citation";
import type { Embedder } from "./embedding";
import { indexVersionFor } from "./indexing";
import { reciprocalRankFusion } from "./rrf";
import { tokenize } from "./tokenize";

/** 数据库中的条文，以及它所属的法律版本。 */
export interface StoredArticle {
  id: string;
  lawId: string;
  lawTitle: string;
  lawShortTitle: string;
  lawType: "law" | "judicial_interpretation";
  versionId: string;
  documentNumber: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  sourceUrl: string;
  number: number;
  path: string[];
  text: string;
}

interface SearchParams {
  indexVersion: string;
  /** 只检索这一天有效的版本。 */
  asOf: string;
  limit: number;
}

/** 检索器对存储层的要求，由 @pla/db 实现。检索方法返回 id，最相关的在前。 */
export interface ArticleStore {
  listLawNames(): Promise<LawName[]>;
  /** 检索数据缺失、过期，或用其他索引版本建立的条文数量。 */
  countUnindexed(indexVersion: string): Promise<number>;
  searchByTerms(params: SearchParams & { terms: string[] }): Promise<string[]>;
  searchByVector(params: SearchParams & { embedding: number[] }): Promise<string[]>;
  /** `asOf` 当天没有有效版本时，返回最新的版本，这样已废止的法律也能引用。 */
  findArticleId(lawId: string, number: number, asOf: string): Promise<string | undefined>;
  getArticlesByIds(ids: string[]): Promise<StoredArticle[]>;
}

/** 一条检索结果：条文本身，加上是否有效、怎么找到的。 */
export interface Evidence extends StoredArticle {
  /** 只有当用户明确点名、但该条文在 `asOf` 当天不适用时，才为 false。 */
  inForce: boolean;
  /** 条文是怎么找到的；名次从 1 开始。 */
  match: { cited: boolean; keywordRank?: number; vectorRank?: number };
}

export interface SearchRequest {
  query: string;
  /** 格式 "YYYY-MM-DD"，必填：如果悄悄默认成今天，就会把错误的法律用在旧事实上。 */
  asOf: string;
  limit?: number;
  signal?: AbortSignal;
}

export interface SearchResult {
  evidence: Evidence[];
  /** 向量服务失败、只有关键词检索结果时为 true。 */
  degraded: boolean;
}

export interface Retriever {
  search(request: SearchRequest): Promise<SearchResult>;
}

export interface RetrieverOptions {
  store: ArticleStore;
  embedder: Embedder;
  /** 融合之前，每种检索方法取多少条。 */
  candidates?: number;
  /** 使用哪些检索方法；评测时会逐个关闭，比较效果。 */
  methods?: { keyword: boolean; vector: boolean };
  onDegraded?: (error: unknown) => void;
}

/** 还有条文没建立索引时抛出。 */
export class IndexNotReadyError extends Error {
  override name = "IndexNotReadyError";
}

/** 创建检索器。 */
export function createRetriever(options: RetrieverOptions): Retriever {
  const { store, embedder, candidates = 50, methods = { keyword: true, vector: true } } = options;
  const indexVersion = indexVersionFor(embedder.model);

  // 只在首次检索时检查索引并读取法律名称，之后使用缓存。
  let lawNames: LawName[] | undefined;
  async function prepare(): Promise<LawName[]> {
    if (lawNames) return lawNames;
    const missing = await store.countUnindexed(indexVersion);
    // 索引不完整时，结果看起来就像“没有这条法律”，所以拒绝检索。
    if (missing > 0) throw new IndexNotReadyError(`${missing} articles are not indexed; run "pnpm data:index"`);
    return (lawNames = await store.listLawNames());
  }

  return {
    async search({ query, asOf, limit = 10, signal }) {
      const laws = await prepare();
      const citations = findCitations(query, laws);
      const params = { indexVersion, asOf, limit: candidates };

      let degraded = false;
      // 向量检索依赖外部服务：失败时降级为只用关键词检索，而不是整体失败。用户主动取消则照常抛出。
      const searchVectors = async (): Promise<string[]> => {
        let embedding: number[] | undefined;
        try {
          [embedding] = await embedder.embed([query], signal);
        } catch (error) {
          if (signal?.aborted) throw error;
          degraded = true;
          options.onDegraded?.(error);
        }
        return embedding ? store.searchByVector({ ...params, embedding }) : [];
      };

      // 三路并行：点名的条文、关键词检索、向量检索。
      const [citedIds, keywordIds, vectorIds] = await Promise.all([
        Promise.all(citations.map((c) => store.findArticleId(c.lawId, c.number, asOf))),
        methods.keyword ? store.searchByTerms({ ...params, terms: [...new Set(tokenize(query))] }) : [],
        methods.vector ? searchVectors() : [],
      ]);

      // 点名的条文放在最前，再接上融合后的结果，去重后截取 limit 条。
      const cited = new Set(citedIds.filter((id) => id !== undefined));
      const fused = reciprocalRankFusion([keywordIds, vectorIds]);
      const ranks = new Map(fused.map((r) => [r.id, r.ranks]));
      const ids = [...new Set([...cited, ...fused.map((r) => r.id)])].slice(0, limit);

      // 数据库返回的顺序不固定，所以先放进 Map，再按 ids 的顺序取出。
      const articles = new Map((await store.getArticlesByIds(ids)).map((a) => [a.id, a]));
      const evidence = ids.flatMap((id): Evidence[] => {
        const article = articles.get(id);
        if (!article) return [];
        const [keywordRank, vectorRank] = ranks.get(id) ?? [];
        return [
          {
            ...article,
            // 有效期是左闭右开：生效当天有效，失效当天无效。日期是 ISO 字符串，可以直接比较大小。
            inForce: article.effectiveFrom <= asOf && (article.effectiveTo === null || asOf < article.effectiveTo),
            match: {
              cited: cited.has(id),
              ...(keywordRank !== undefined ? { keywordRank } : {}),
              ...(vectorRank !== undefined ? { vectorRank } : {}),
            },
          },
        ];
      });
      return { evidence, degraded };
    },
  };
}
