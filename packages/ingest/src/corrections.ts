import type { ArticleRecord, Corrections } from "./manifest";

/** 替换指定条文的文本。`from` 必须与原文完全一致，这样网页在编写勘误之后如果变过，勘误就不会被误用。 */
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
  // 还有剩余，说明勘误指向了不存在的条文。
  if (byNumber.size > 0) throw new Error(`Corrections for unknown articles: ${[...byNumber.keys()].join(", ")}`);
  return result;
}
