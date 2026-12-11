import { formatArticleLabel, formatChineseNumber } from "./article-number";

/** Items (项) are printed as their own paragraph but belong to the clause above them. */
const ITEM = /^（[一二三四五六七八九十]+）/;

/**
 * Label of the place a quote comes from, e.g. "第五百八十五条第二款". The clause is left out when the
 * article has only one, or when the quote runs across several.
 */
export function formatQuoteLabel(number: number, text: string, quote: string): string {
  const article = formatArticleLabel(number);
  const clauses: string[] = [];
  for (const line of text.split("\n")) {
    if (ITEM.test(line) && clauses.length > 0) clauses[clauses.length - 1] += line;
    else clauses.push(line);
  }
  if (clauses.length < 2) return article;
  const needle = quote.replace(/\s/g, "");
  const found = clauses.flatMap((clause, i) => (clause.replace(/\s/g, "").includes(needle) ? [i + 1] : []));
  return found.length === 1 ? `${article}第${formatChineseNumber(found[0]!)}款` : article;
}
