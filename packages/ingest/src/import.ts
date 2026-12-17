import { saveLawVersion, type Database, type SaveResult } from "@pla/db";
import { createHash } from "node:crypto";
import type { ArticleRecord, Source } from "./manifest";
import { findProblems } from "./quality";

/** 把一部法律的一个版本写入数据库。 */
export async function importLaw(db: Database, entry: Source, articles: ArticleRecord[]): Promise<SaveResult> {
  const { law, version, source } = entry;
  // JSONL 文件可以通过 pull request 修改，所以这里再检查一次，而不只是在生成时检查。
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
