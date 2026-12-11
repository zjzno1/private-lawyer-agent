import { and, asc, eq, gt, isNull, lte, or, sql, type InferSelectModel } from "drizzle-orm";
import type { Database } from "./client";
import { articles, laws, lawVersions } from "./schema";

export type Law = InferSelectModel<typeof laws>;
export type LawVersion = InferSelectModel<typeof lawVersions>;
export type Article = InferSelectModel<typeof articles>;

export interface LawVersionInput {
  law: Law;
  version: Omit<LawVersion, "lawId" | "importedAt">;
  articles: Omit<Article, "id" | "versionId">[];
}

export interface SaveResult {
  inserted: number;
  updated: number;
  unchanged: number;
}

/**
 * Writes one version with all its articles in a single transaction. Running it again with the same
 * input changes nothing. Articles missing from the input are never deleted: they make the count check
 * fail, because silently dropping statute text would be worse than stopping.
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
      // xmax is 0 for a freshly inserted row and set for an updated one.
      .returning({ inserted: sql<boolean>`(xmax = 0)` });

    const stored = await tx.$count(articles, eq(articles.versionId, versionId));
    if (stored !== input.version.articleCount) {
      throw new Error(`${versionId}: expected ${input.version.articleCount} articles, database has ${stored}`);
    }

    const inserted = written.filter((r) => r.inserted).length;
    return { inserted, updated: written.length - inserted, unchanged: input.articles.length - written.length };
  });
}

export type VersionLookup =
  | { status: "found"; version: LawVersion }
  /** The law is known, but none of its stored versions was in force on that day. */
  | { status: "not_in_force" }
  | { status: "unknown_law" };

/** Finds the text of a law that was in force on `asOf` ("YYYY-MM-DD"). */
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

export async function getArticle(db: Database, versionId: string, number: number): Promise<Article | undefined> {
  const [article] = await db
    .select()
    .from(articles)
    .where(and(eq(articles.versionId, versionId), eq(articles.number, number)));
  return article;
}

export async function listArticles(db: Database, versionId: string): Promise<Article[]> {
  return db.select().from(articles).where(eq(articles.versionId, versionId)).orderBy(asc(articles.number));
}
