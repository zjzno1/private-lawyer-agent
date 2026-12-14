import { createHash } from "node:crypto";
import { applyCorrections } from "./corrections";
import { extractParagraphs } from "./extract";
import type { ArticleRecord, Corrections, Source } from "./manifest";
import { parseArticles } from "./parse";
import { findProblems } from "./quality";

/** Converts a downloaded page into verified articles. Throws rather than returning doubtful text. */
export function buildArticles(html: Buffer, { source, version }: Source, corrections?: Corrections): ArticleRecord[] {
  const sha256 = createHash("sha256").update(html).digest("hex");
  if (sha256 !== source.sha256) {
    throw new Error(`${source.file} has changed: sha256 is ${sha256}, the manifest expects ${source.sha256}`);
  }

  const paragraphs = extractParagraphs(html.toString("utf8"), source.selector);
  const parsed = parseArticles(paragraphs, source.endMarker);
  const articles = corrections ? applyCorrections(parsed, corrections) : parsed;

  const problems = findProblems(articles, version.articleCount, { noHeadings: source.noHeadings });
  if (problems.length > 0) {
    throw new Error(`${version.id}: ${problems.length} problem(s)\n${problems.slice(0, 20).map((p) => `  - ${p}`).join("\n")}`);
  }
  return articles;
}
