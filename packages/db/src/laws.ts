import { and, asc, eq, gt, isNull, lte, or, sql, type InferSelectModel } from "drizzle-orm";
import type { Database } from "./client";
import { articles, laws, lawVersions } from "./schema";

export type Law = InferSelectModel<typeof laws>;
export type LawVersion = InferSelectModel<typeof lawVersions>;
export type Article = InferSelectModel<typeof articles>;

/** 导入一个法律版本所需的全部数据。 */
export interface LawVersionInput {
  law: Law;
  version: Omit<LawVersion, "lawId" | "importedAt">;
  articles: Omit<Article, "id" | "versionId">[];
}

/** 导入结果：新增、更新、未变化的条文数量。 */
export interface SaveResult {
  inserted: number;
  updated: number;
  unchanged: number;
}

/**
 * 在一个事务中写入一个版本及其全部条文。用同样的输入再次执行，不会有任何变化。输入中缺少的条文不会被删除，
 * 而是让数量检查失败，因为悄悄丢掉法条原文比中止更糟糕。
 */
export async function saveLawVersion(db: Database, input: LawVersionInput): Promise<SaveResult> {
  return db.transaction(async (tx) => {
    const { id: lawId, ...lawFields } = input.law;
    await tx.insert(laws).values(input.law).onConflictDoUpdate({ target: laws.id, set: lawFields });

    const { id: versionId, ...versionFields } = input.version;
    await tx
      .insert(lawVersions)
      .values({ ...input.version, lawId })
      .onConflictDoUpdate({ target: lawVersions.id, set: { ...versionFields, lawId } });

    // 内容哈希相同时跳过更新，所以 written 只包含新增和真正改变的行。
    const written = await tx
      .insert(articles)
      .values(input.articles.map((a) => ({ ...a, versionId })))
      .onConflictDoUpdate({
        target: [articles.versionId, articles.number],
        set: {
          path: sql`excluded.path`,
          text: sql`excluded.text`,
          contentHash: sql`excluded.content_hash`,
        },
        setWhere: sql`${articles.contentHash} <> excluded.content_hash`,
      })
      // 新插入的行 xmax 为 0，更新过的行不为 0。
      .returning({ inserted: sql<boolean>`(xmax = 0)` });

    // 核对总数；不一致时抛出异常，整个事务回滚。
    const stored = await tx.$count(articles, eq(articles.versionId, versionId));
    if (stored !== input.version.articleCount) {
      throw new Error(`${versionId}: expected ${input.version.articleCount} articles, database has ${stored}`);
    }

    const inserted = written.filter((r) => r.inserted).length;
    return { inserted, updated: written.length - inserted, unchanged: input.articles.length - written.length };
  });
}

/** 版本查找的三种结果。 */
export type VersionLookup =
  | { status: "found"; version: LawVersion }
  /** 收录了这部法律，但没有任何版本在那一天有效。 */
  | { status: "not_in_force" }
  | { status: "unknown_law" };

/** 查找在 `asOf`（"YYYY-MM-DD"）当天有效的法律版本。 */
export async function findVersion(db: Database, lawId: string, asOf: string): Promise<VersionLookup> {
  const [version] = await db
    .select()
    .from(lawVersions)
    .where(
      and(
        eq(lawVersions.lawId, lawId),
        lte(lawVersions.effectiveFrom, asOf),
        or(isNull(lawVersions.effectiveTo), gt(lawVersions.effectiveTo, asOf)),
      ),
    );
  if (version) return { status: "found", version };
  const known = await db.$count(laws, eq(laws.id, lawId));
  return { status: known > 0 ? "not_in_force" : "unknown_law" };
}

/** 读取某个版本的一条条文。 */
export async function getArticle(db: Database, versionId: string, number: number): Promise<Article | undefined> {
  const [article] = await db
    .select()
    .from(articles)
    .where(and(eq(articles.versionId, versionId), eq(articles.number, number)));
  return article;
}

/** 按编号顺序读取某个版本的全部条文。 */
export async function listArticles(db: Database, versionId: string): Promise<Article[]> {
  return db.select().from(articles).where(eq(articles.versionId, versionId)).orderBy(asc(articles.number));
}
