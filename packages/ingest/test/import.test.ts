import { findVersion, getArticle, listArticles, saveLawVersion } from "@pla/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readArticles, readManifest } from "../src/data-dir";
import { importLaw } from "../src/import";
import { createTestDatabase, hasDatabase, type TestDatabase } from "../../db/test/test-database";

describe.runIf(hasDatabase)("import (integration)", () => {
  let test: TestDatabase;
  let db: TestDatabase["db"];

  const importAll = async () => {
    const results = [];
    for (const entry of await readManifest()) results.push(await importLaw(db, entry, await readArticles(entry.version.id)));
    return results;
  };

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });

  afterAll(() => test.drop());

  it("imports everything once and changes nothing the second time", async () => {
    const first = await importAll();
    expect(first.reduce((n, r) => n + r.inserted, 0)).toBe(1260 + 428 + 39 + 69 + 30 + 247 + 96 + 55 + 45 + 71);
    const before = await listArticles(db, "civil-code-2020");

    for (const r of await importAll()) expect(r).toMatchObject({ inserted: 0, updated: 0 });
    expect(await listArticles(db, "civil-code-2020")).toEqual(before);
  });

  it("updates only the article that changed and keeps its id", async () => {
    const [entry] = await readManifest();
    const articles = await readArticles(entry!.version.id);
    const edited = articles.map((a) => (a.number === 585 ? { ...a, text: "测试。" } : a));
    expect(await importLaw(db, entry!, edited)).toEqual({ inserted: 0, updated: 1, unchanged: 1259 });
    expect(await getArticle(db, "civil-code-2020", 585)).toMatchObject({ id: "civil-code-2020:585", text: "测试。" });
    expect(await importLaw(db, entry!, articles)).toMatchObject({ updated: 1 });
  });

  it.each([
    ["contract-law", "1999-09-30", "not_in_force"],
    ["contract-law", "1999-10-01", "contract-law-1999"],
    ["contract-law", "2020-12-31", "contract-law-1999"],
    ["contract-law", "2021-01-01", "not_in_force"],
    ["civil-code", "2020-12-31", "not_in_force"],
    ["civil-code", "2021-01-01", "civil-code-2020"],
    ["technology-contract-law", "1999-09-30", "technology-contract-law-1987"],
    ["technology-contract-law", "1999-10-01", "not_in_force"],
    ["no-such-law", "2021-01-01", "unknown_law"],
  ])("%s on %s -> %s", async (law, asOf, expected) => {
    const found = await findVersion(db, law, asOf);
    expect(found.status === "found" ? found.version.id : found.status).toBe(expected);
  });

  it("returns dates as plain strings", async () => {
    const found = await findVersion(db, "civil-code", "2026-12-11");
    expect(found).toMatchObject({ status: "found", version: { effectiveFrom: "2021-01-01", effectiveTo: null } });
  });

  it("rolls back completely when the article count is wrong", async () => {
    const [entry] = await readManifest();
    const { source, version, law } = entry!;
    const input = {
      law: { ...law, id: "rollback", title: "x" },
      version: {
        ...version,
        id: "rollback-v1",
        articleCount: 2,
        sourceUrl: source.url,
        sourcePublisher: source.publisher,
        sourceSha256: source.sha256,
      },
      articles: [{ number: 1, path: ["总则"], text: "甲。", contentHash: "h" }],
    };
    await expect(saveLawVersion(db, input)).rejects.toThrow("expected 2 articles, database has 1");
    expect((await findVersion(db, "rollback", "2022-01-01")).status).toBe("unknown_law");
  });

  it("lets the database reject overlapping versions of one law", async () => {
    const insert = (id: string, from: string, to: string | null) =>
      test.pool.query(
        `INSERT INTO law_versions (id, law_id, document_number, adopted_on, published_on, effective_from, effective_to,
           article_count, source_url, source_publisher, source_sha256)
         VALUES ($1, 'contract-law', 'x', $2, $2, $2, $3, 1, 'u', 'p', 'h')`,
        [id, from, to],
      );
    await expect(insert("overlap", "2020-12-31", null)).rejects.toThrow("law_versions_no_overlap");
    await expect(insert("adjacent", "2021-01-01", null)).resolves.toBeDefined();
  });
});
