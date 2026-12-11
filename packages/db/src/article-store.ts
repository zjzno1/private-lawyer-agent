import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "./client";
import { articleIndex, articles, laws, lawVersions } from "./schema";

interface SearchParams {
  indexVersion: string;
  asOf: string;
  limit: number;
}

export interface ArticleIndexInput {
  versionId: string;
  number: number;
  contentHash: string;
  /** Terms in text order; repeated terms are counted. */
  terms: string[];
  embedding: number[];
}

/** BM25 parameters: how fast repeated terms saturate, and how strongly long articles are penalised. */
const K1 = 1.2;
const B = 0.75;

const inForceOn = (asOf: string) =>
  sql`v.effective_from <= ${asOf}::date AND (v.effective_to IS NULL OR v.effective_to > ${asOf}::date)`;

const isCurrent = (indexVersion: string) =>
  and(eq(articleIndex.indexVersion, indexVersion), eq(articleIndex.contentHash, articles.contentHash));

/** Read access for retrieval. Every search filters by date inside the query, not on its results. */
export function createArticleStore(db: Database) {
  return {
    async listLawNames() {
      return db.select({ id: laws.id, title: laws.title, shortTitle: laws.shortTitle, aliases: laws.aliases }).from(laws);
    },

    async countUnindexed(indexVersion: string): Promise<number> {
      return (await listUnindexed(db, indexVersion)).length;
    },

    /**
     * BM25 over the stored terms. PostgreSQL's own ts_rank ignores how common a term is, so words like
     * "合同", which appear in most articles, would count as much as the rare words that matter.
     */
    async searchByTerms({ terms, asOf, indexVersion, limit }: SearchParams & { terms: string[] }): Promise<string[]> {
      if (terms.length === 0) return [];
      const { rows } = await db.execute<{ id: string }>(sql`
        WITH candidates AS (
          SELECT i.version_id, i.number, i.terms, i.term_count
          FROM article_index i JOIN law_versions v ON v.id = i.version_id
          WHERE i.index_version = ${indexVersion} AND ${inForceOn(asOf)}
        ),
        totals AS (SELECT count(*)::float AS n, avg(term_count)::float AS avg_length FROM candidates),
        hits AS (
          SELECT c.version_id, c.number, c.term_count, t.lexeme, cardinality(t.positions)::float AS tf
          FROM candidates c CROSS JOIN LATERAL unnest(c.terms) AS t(lexeme, positions, weights)
          WHERE t.lexeme = ANY(${sql.param(terms)}::text[])
        ),
        idf AS (
          SELECT lexeme, ln(1 + (n - count(*) + 0.5) / (count(*) + 0.5)) AS idf
          FROM hits CROSS JOIN totals GROUP BY lexeme, n
        )
        SELECT h.version_id || ':' || h.number AS id
        FROM hits h JOIN idf USING (lexeme) CROSS JOIN totals
        GROUP BY h.version_id, h.number
        ORDER BY sum(idf * h.tf * (${K1}::float + 1)
                   / (h.tf + ${K1}::float * (1 - ${B}::float + ${B}::float * h.term_count / avg_length))) DESC,
                 h.version_id, h.number
        LIMIT ${limit}`);
      return rows.map((r) => r.id);
    },

    async searchByVector({ embedding, asOf, indexVersion, limit }: SearchParams & { embedding: number[] }): Promise<string[]> {
      const { rows } = await db.execute<{ id: string }>(sql`
        SELECT i.version_id || ':' || i.number AS id
        FROM article_index i JOIN law_versions v ON v.id = i.version_id
        WHERE i.index_version = ${indexVersion} AND ${inForceOn(asOf)}
        ORDER BY i.embedding <=> ${JSON.stringify(embedding)}::vector, i.version_id, i.number
        LIMIT ${limit}`);
      return rows.map((r) => r.id);
    },

    async findArticleId(lawId: string, number: number, asOf: string): Promise<string | undefined> {
      const { rows } = await db.execute<{ id: string }>(sql`
        SELECT a.id FROM articles a JOIN law_versions v ON v.id = a.version_id
        WHERE v.law_id = ${lawId} AND a.number = ${number}
        ORDER BY (${inForceOn(asOf)}) DESC, v.effective_from DESC
        LIMIT 1`);
      return rows[0]?.id;
    },

    async getArticlesByIds(ids: string[]) {
      if (ids.length === 0) return [];
      return db
        .select({
          id: articles.id,
          lawId: laws.id,
          lawTitle: laws.title,
          lawShortTitle: laws.shortTitle,
          lawType: laws.type,
          versionId: lawVersions.id,
          documentNumber: lawVersions.documentNumber,
          effectiveFrom: lawVersions.effectiveFrom,
          effectiveTo: lawVersions.effectiveTo,
          sourceUrl: lawVersions.sourceUrl,
          number: articles.number,
          path: articles.path,
          text: articles.text,
        })
        .from(articles)
        .innerJoin(lawVersions, eq(lawVersions.id, articles.versionId))
        .innerJoin(laws, eq(laws.id, lawVersions.lawId))
        .where(inArray(articles.id, ids));
    },
  };
}

/** Articles whose search data is missing, stale, or built with another index version. */
export async function listUnindexed(db: Database, indexVersion: string) {
  return db
    .select({
      versionId: articles.versionId,
      number: articles.number,
      contentHash: articles.contentHash,
      path: articles.path,
      text: articles.text,
      lawShortTitle: laws.shortTitle,
    })
    .from(articles)
    .innerJoin(lawVersions, eq(lawVersions.id, articles.versionId))
    .innerJoin(laws, eq(laws.id, lawVersions.lawId))
    .leftJoin(
      articleIndex,
      and(
        eq(articleIndex.versionId, articles.versionId),
        eq(articleIndex.number, articles.number),
        isCurrent(indexVersion),
      ),
    )
    .where(isNull(articleIndex.versionId))
    .orderBy(articles.versionId, articles.number);
}

/** Writes search data for a batch of articles, replacing what was there. */
export async function saveArticleIndex(db: Database, indexVersion: string, rows: ArticleIndexInput[]): Promise<void> {
  if (rows.length === 0) return;
  await db
    .insert(articleIndex)
    .values(
      rows.map(({ terms, ...row }) => ({
        ...row,
        indexVersion,
        terms: toTsvector(terms),
        termCount: terms.length,
      })),
    )
    .onConflictDoUpdate({
      target: [articleIndex.versionId, articleIndex.number],
      set: {
        indexVersion: sql`excluded.index_version`,
        contentHash: sql`excluded.content_hash`,
        terms: sql`excluded.terms`,
        termCount: sql`excluded.term_count`,
        embedding: sql`excluded.embedding`,
      },
    });
}

/**
 * Builds the tsvector literal from finished terms. `to_tsvector` would run PostgreSQL's parser over
 * them again, and its result for Chinese depends on the database locale.
 */
function toTsvector(terms: string[]): string {
  const positions = new Map<string, number[]>();
  terms.forEach((term, i) => positions.set(term, [...(positions.get(term) ?? []), i + 1]));
  return [...positions].map(([term, at]) => `'${term.replace(/['\\]/g, "$&$&")}':${at.join(",")}`).join(" ");
}
