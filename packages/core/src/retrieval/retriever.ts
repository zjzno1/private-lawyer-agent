import { findCitations, type LawName } from "./citation";
import type { Embedder } from "./embedding";
import { indexVersionFor } from "./indexing";
import { reciprocalRankFusion } from "./rrf";
import { tokenize } from "./tokenize";

/** A stored article together with the version it belongs to. */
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
  /** Only versions in force on this day are searched. */
  asOf: string;
  limit: number;
}

/** What the retriever needs from storage; implemented by @pla/db. Searches return ids, best first. */
export interface ArticleStore {
  listLawNames(): Promise<LawName[]>;
  /** Articles whose search data is missing, stale, or built with another index version. */
  countUnindexed(indexVersion: string): Promise<number>;
  searchByTerms(params: SearchParams & { terms: string[] }): Promise<string[]>;
  searchByVector(params: SearchParams & { embedding: number[] }): Promise<string[]>;
  /** Falls back to the latest version when none is in force on `asOf`, so repealed laws can be quoted. */
  findArticleId(lawId: string, number: number, asOf: string): Promise<string | undefined>;
  getArticlesByIds(ids: string[]): Promise<StoredArticle[]>;
}

export interface Evidence extends StoredArticle {
  /** False only for an article the query named explicitly although it does not apply on `asOf`. */
  inForce: boolean;
  /** How the article was found; ranks are one-based. */
  match: { cited: boolean; keywordRank?: number; vectorRank?: number };
}

export interface SearchRequest {
  query: string;
  /** "YYYY-MM-DD". Required: silently defaulting to today would apply the wrong law to old facts. */
  asOf: string;
  limit?: number;
  signal?: AbortSignal;
}

export interface SearchResult {
  evidence: Evidence[];
  /** True when the embedding service failed and only keyword results are included. */
  degraded: boolean;
}

export interface Retriever {
  search(request: SearchRequest): Promise<SearchResult>;
}

export interface RetrieverOptions {
  store: ArticleStore;
  embedder: Embedder;
  /** Results taken from each search method before fusion. */
  candidates?: number;
  /** Which methods to use; evaluation switches them off one at a time. */
  methods?: { keyword: boolean; vector: boolean };
  onDegraded?: (error: unknown) => void;
}

export class IndexNotReadyError extends Error {
  override name = "IndexNotReadyError";
}

export function createRetriever(options: RetrieverOptions): Retriever {
  const { store, embedder, candidates = 50, methods = { keyword: true, vector: true } } = options;
  const indexVersion = indexVersionFor(embedder.model);

  let lawNames: LawName[] | undefined;
  async function prepare(): Promise<LawName[]> {
    if (lawNames) return lawNames;
    const missing = await store.countUnindexed(indexVersion);
    // An incomplete index would just look like "no such law", so refuse to search it.
    if (missing > 0) throw new IndexNotReadyError(`${missing} articles are not indexed; run "pnpm data:index"`);
    return (lawNames = await store.listLawNames());
  }

  return {
    async search({ query, asOf, limit = 10, signal }) {
      const laws = await prepare();
      const citations = findCitations(query, laws);
      const params = { indexVersion, asOf, limit: candidates };

      let degraded = false;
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

      const [citedIds, keywordIds, vectorIds] = await Promise.all([
        Promise.all(citations.map((c) => store.findArticleId(c.lawId, c.number, asOf))),
        methods.keyword ? store.searchByTerms({ ...params, terms: [...new Set(tokenize(query))] }) : [],
        methods.vector ? searchVectors() : [],
      ]);

      const cited = new Set(citedIds.filter((id) => id !== undefined));
      const fused = reciprocalRankFusion([keywordIds, vectorIds]);
      const ranks = new Map(fused.map((r) => [r.id, r.ranks]));
      const ids = [...new Set([...cited, ...fused.map((r) => r.id)])].slice(0, limit);

      const articles = new Map((await store.getArticlesByIds(ids)).map((a) => [a.id, a]));
      const evidence = ids.flatMap((id): Evidence[] => {
        const article = articles.get(id);
        if (!article) return [];
        const [keywordRank, vectorRank] = ranks.get(id) ?? [];
        return [
          {
            ...article,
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
