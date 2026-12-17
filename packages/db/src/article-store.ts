import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "./client";
import { articleIndex, articles, laws, lawVersions } from "./schema";

/** 各检索方法共用的参数。 */
interface SearchParams {
  indexVersion: string;
  asOf: string;
  limit: number;
}

/** 一条条文的索引数据。 */
export interface ArticleIndexInput {
  versionId: string;
  number: number;
  contentHash: string;
  /** 按原文顺序排列的检索词；重复的词会计数。 */
  terms: string[];
  embedding: number[];
}

/** BM25 参数：K1 控制重复词的得分多快趋于饱和，B 控制对长条文的惩罚力度。 */
const K1 = 1.2;
const B = 0.75;

/** SQL 条件：该版本在 asOf 当天有效（左闭右开）。 */
const inForceOn = (asOf: string) =>
  sql`v.effective_from <= ${asOf}::date AND (v.effective_to IS NULL OR v.effective_to > ${asOf}::date)`;

/** SQL 条件：索引是用当前版本建立的，并且条文内容没有改变。 */
const isCurrent = (indexVersion: string) =>
  and(eq(articleIndex.indexVersion, indexVersion), eq(articleIndex.contentHash, articles.contentHash));

/** 供检索使用的只读接口。每次检索都在查询内部按日期过滤，而不是对结果过滤。 */
export function createArticleStore(db: Database) {
  return {
    async listLawNames() {
      return db.select({ id: laws.id, title: laws.title, shortTitle: laws.shortTitle, aliases: laws.aliases }).from(laws);
    },

    async countUnindexed(indexVersion: string): Promise<number> {
      return (await listUnindexed(db, indexVersion)).length;
    },

    /**
     * 对保存的检索词计算 BM25。PostgreSQL 自带的 ts_rank 不考虑一个词有多常见，所以“合同”
     * 这种大多数条文都有的词，会和真正关键的罕见词得到同样的权重。
     * 查询分四步：candidates 选出当天有效的条文；totals 计算条文总数和平均长度；hits 找出命中的词及其词频（tf）；
     * idf 计算每个词的稀有程度。最后按 BM25 公式求和排序。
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

    /** 向量检索。<=> 是 pgvector 的余弦距离，越小越相似。 */
    async searchByVector({ embedding, asOf, indexVersion, limit }: SearchParams & { embedding: number[] }): Promise<string[]> {
      const { rows } = await db.execute<{ id: string }>(sql`
        SELECT i.version_id || ':' || i.number AS id
        FROM article_index i JOIN law_versions v ON v.id = i.version_id
        WHERE i.index_version = ${indexVersion} AND ${inForceOn(asOf)}
        ORDER BY i.embedding <=> ${JSON.stringify(embedding)}::vector, i.version_id, i.number
        LIMIT ${limit}`);
      return rows.map((r) => r.id);
    },

    /** 按编号查找条文：优先返回当天有效的版本，没有则返回最新的版本。 */
    async findArticleId(lawId: string, number: number, asOf: string): Promise<string | undefined> {
      const { rows } = await db.execute<{ id: string }>(sql`
        SELECT a.id FROM articles a JOIN law_versions v ON v.id = a.version_id
        WHERE v.law_id = ${lawId} AND a.number = ${number}
        ORDER BY (${inForceOn(asOf)}) DESC, v.effective_from DESC
        LIMIT 1`);
      return rows[0]?.id;
    },

    /** 按 id 批量读取条文全文和所属法律。返回顺序不固定，由调用方重新排列。 */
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

/** 检索数据缺失、过期，或用其他索引版本建立的条文。 */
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
    // 左连接最新的索引，连接不上（为 null）的就是需要重新建立索引的。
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

/** 写入一批条文的检索数据，覆盖原有数据。 */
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
 * 用分好的词直接拼出 tsvector 字面量。如果用 `to_tsvector`，PostgreSQL 会再解析一遍，
 * 而且中文的结果取决于数据库的区域设置。
 */
function toTsvector(terms: string[]): string {
  const positions = new Map<string, number[]>();
  // 记录每个词出现的位置，位置的数量就是词频。
  terms.forEach((term, i) => positions.set(term, [...(positions.get(term) ?? []), i + 1]));
  // 单引号和反斜杠要写两遍，这是 tsvector 字面量的转义规则。
  return [...positions].map(([term, at]) => `'${term.replace(/['\\]/g, "$&$&")}':${at.join(",")}`).join(" ");
}
