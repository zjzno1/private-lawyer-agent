import { saveLawVersion, type Database, type SaveResult } from "@pla/db";
import { createHash } from "node:crypto";
import type { ArticleRecord, Source } from "./manifest";
import { findProblems } from "./quality";

export async function importLaw(db: Database, entry: Source, articles: ArticleRecord[]): Promise<SaveResult> {
  const { law, version, source } = entry;
  // The JSONL files are edited by pull request, so they are checked again here and not only at build time.
  const problems = findProblems(articles, version.articleCount, { noHeadings: source.noHeadings });
  if (problems.length > 0) throw new Error(`${version.id}: ${problems.join("; ")}`);

  return saveLawVersion(db, {
    law,
    version: {
      ...version,
      sourceUrl: source.url,
      sourcePublisher: source.publisher,
      sourceSha256: source.sha256,
    },
    articles: articles.map((a) => ({
      ...a,
      contentHash: createHash("sha256").update(JSON.stringify([a.path, a.text])).digest("hex"),
    })),
  });
}
