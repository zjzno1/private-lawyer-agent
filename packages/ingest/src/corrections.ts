import type { ArticleRecord, Corrections } from "./manifest";

/**
 * Replaces the text of the listed articles. `from` must match exactly, so a correction can never be
 * applied to a page that has changed since the correction was written.
 */
export function applyCorrections(articles: ArticleRecord[], corrections: Corrections): ArticleRecord[] {
  const byNumber = new Map(corrections.articles.map((c) => [c.number, c]));
  if (byNumber.size !== corrections.articles.length) throw new Error("Corrections list an article twice");

  const result = articles.map((article) => {
    const correction = byNumber.get(article.number);
    if (!correction) return article;
    byNumber.delete(article.number);
    if (correction.from !== article.text) {
      throw new Error(`Correction for article ${article.number} does not match the source text`);
    }
    return { ...article, text: correction.to };
  });
  if (byNumber.size > 0) throw new Error(`Corrections for unknown articles: ${[...byNumber.keys()].join(", ")}`);
  return result;
}
