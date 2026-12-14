import { createRetriever, indexVersionFor, tokenize, type Embedder, type Retriever } from "@pla/core/retrieval";
import { createArticleStore, saveLawVersion } from "@pla/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readArticles, readManifest } from "../src/data-dir";
import { importLaw } from "../src/import";
import { indexArticles } from "../src/index-articles";
import { createTestDatabase, hasDatabase, type TestDatabase } from "../../db/test/test-database";

/** Deterministic stand-in for the model: texts that share characters get similar vectors. */
const embedder: Embedder = {
  model: "fake",
  embed: async (texts) =>
    texts.map((text) => {
      const vector = new Array<number>(1024).fill(0);
      for (const char of text) vector[char.codePointAt(0)! % 1024]! += 1;
      const length = Math.hypot(...vector);
      return vector.map((x) => x / length);
    }),
};

const manifest = await readManifest();
const total = manifest.reduce((n, m) => n + m.version.articleCount, 0);

describe.runIf(hasDatabase)("search (integration)", () => {
  let test: TestDatabase;
  let retriever: Retriever;
  const indexVersion = indexVersionFor("fake");
  const ids = async (query: string, asOf: string, limit?: number) =>
    (await retriever.search({ query, asOf, ...(limit ? { limit } : {}) })).evidence.map((e) => e.id);

  beforeAll(async () => {
    test = await createTestDatabase();
    for (const entry of manifest) await importLaw(test.db, entry, await readArticles(entry.version.id));
    retriever = createRetriever({ store: createArticleStore(test.db), embedder });
  });

  afterAll(() => test.drop());

  it("refuses to search before the index is complete", async () => {
    await expect(retriever.search({ query: "违约金", asOf: "2026-01-01" })).rejects.toThrow(`${total} articles are not indexed`);
  });

  it("indexes every article once, then only those that changed", async () => {
    expect(await indexArticles(test.db, embedder)).toBe(total);
    expect(await indexArticles(test.db, embedder)).toBe(0);

    const [entry] = await readManifest();
    const articles = await readArticles(entry!.version.id);
    await importLaw(test.db, entry!, articles.map((a) => (a.number === 1 ? { ...a, text: "测试。" } : a)));
    expect(await indexArticles(test.db, embedder)).toBe(1);
    await importLaw(test.db, entry!, articles);
    expect(await indexArticles(test.db, embedder)).toBe(1);
  });

  it("treats an index built with another model as missing", async () => {
    const store = createArticleStore(test.db);
    expect(await store.countUnindexed(indexVersion)).toBe(0);
    expect(await store.countUnindexed(indexVersionFor("other-model"))).toBe(total);
  });

  it.each([
    ["1999-09-30", ["technology-contract-law-1987", "guarantee-law-1995"]],
    ["1999-10-01", ["contract-law-1999", "guarantee-law-1995"]],
    ["2020-12-31", ["contract-law-1999", "spc-contract-law-2-2009", "property-law-2007", "guarantee-law-1995"]],
    ["2021-01-01", ["civil-code-2020", "spc-civil-code-security-2020", "spc-construction-contract-2020"]],
  ])("searches only the laws in force on %s", async (asOf, versions) => {
    const found = await ids("约定的违约金过分高于造成的损失", asOf, 50);
    expect(found).toHaveLength(50);
    expect(new Set(found.map((id) => id.split(":")[0]))).toEqual(new Set(versions));
  });

  it("finds nothing on a day when no stored law was in force", async () => {
    expect(await ids("违约金", "1987-10-31")).toEqual([]);
  });

  it("ranks rare words above common ones", async () => {
    const found = await createArticleStore(test.db).searchByTerms({
      terms: tokenize("合同 当事人 定金"),
      asOf: "2026-01-01",
      indexVersion,
      limit: 5,
    });
    expect(found).toContain("civil-code-2020:586");
    expect(found).toContain("civil-code-2020:587");
  });

  it("puts a cited article first and marks a repealed one", async () => {
    const { evidence } = await retriever.search({ query: "合同法第94条和民法典第563条", asOf: "2026-01-01" });
    expect(evidence.slice(0, 2).map((e) => [e.id, e.inForce, e.match.cited])).toEqual([
      ["contract-law-1999:94", false, true],
      ["civil-code-2020:563", true, true],
    ]);
    expect(evidence).toHaveLength(10);
    expect(new Set(evidence.map((e) => e.id)).size).toBe(10);
  });

  it("is safe with quotes, backslashes and queries without any word", async () => {
    await expect(ids(`'); DROP TABLE laws; -- \\ "定金"`, "2026-01-01")).resolves.toHaveLength(10);
    const { evidence } = await retriever.search({ query: "？！", asOf: "2026-01-01" });
    expect(evidence.every((e) => e.match.keywordRank === undefined)).toBe(true);
  });

  it("removes search data together with its article", async () => {
    const [entry] = await readManifest();
    const { law, version, source } = entry!;
    await saveLawVersion(test.db, {
      law: { ...law, id: "temp" },
      version: {
        ...version,
        id: "temp-v1",
        articleCount: 1,
        sourceUrl: source.url,
        sourcePublisher: source.publisher,
        sourceSha256: source.sha256,
      },
      articles: [{ number: 1, path: ["总则"], text: "甲。", contentHash: "h" }],
    });
    await indexArticles(test.db, embedder);
    const count = async () =>
      (await test.pool.query("SELECT count(*)::int AS n FROM article_index WHERE version_id = 'temp-v1'")).rows[0].n;
    expect(await count()).toBe(1);
    await test.pool.query("DELETE FROM articles WHERE version_id = 'temp-v1'");
    expect(await count()).toBe(0);
  });
});
