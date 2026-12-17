import { formatArticleLabel, formatChineseNumber } from "./article-number";

/** “项”单独成段印刷，但属于它上面的那一款。 */
const ITEM = /^（[一二三四五六七八九十]+）/;

/** 引文出处的标签，例如“第五百八十五条第二款”。条文只有一款，或者引文跨越多款时，省略款号。 */
export function formatQuoteLabel(number: number, text: string, quote: string): string {
  const article = formatArticleLabel(number);
  const clauses: string[] = [];
  // 先把正文按行切分成“款”，以“（一）”开头的“项”并入上一款。
  for (const line of text.split("\n")) {
    if (ITEM.test(line) && clauses.length > 0) clauses[clauses.length - 1] += line;
    else clauses.push(line);
  }
  if (clauses.length < 2) return article;
  // 忽略空白查找引文所在的款；只有恰好一款匹配时才标注款号。
  const needle = quote.replace(/\s/g, "");
  const found = clauses.flatMap((clause, i) => (clause.replace(/\s/g, "").includes(needle) ? [i + 1] : []));
  return found.length === 1 ? `${article}第${formatChineseNumber(found[0]!)}款` : article;
}
