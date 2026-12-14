import type { ArticleRecord } from "./manifest";

const CHECKS: { name: string; fails: (line: string) => boolean }[] = [
  { name: "web page residue", fails: (l) => /https?:|版权所有|责任编辑|ICP备|点击右键|打印本页/.test(l) },
  // Anything outside Chinese text, full-width punctuation, digits, capitals (LPR) and "%" hints at a decoding problem.
  { name: "unexpected character", fails: (l) => /[^一-鿿〇，。、；：？！（）《》〈〉“”‘’〔〕—…·0-9A-Z%]/.test(l) },
  { name: "missing closing punctuation", fails: (l) => !/[。；：]”?$/.test(l) },
  { name: "article label inside the text", fails: (l) => /[。；]第[一二三四五六七八九十百千零]+条(?![、和至的规第之（])/.test(l) },
];

export interface QualityOptions {
  /** The text has no parts or chapters: every heading path must be empty instead of present. */
  noHeadings?: boolean | undefined;
}

/** Returns every problem found; an empty list means the text may be published. */
export function findProblems(articles: ArticleRecord[], expectedCount: number, { noHeadings = false }: QualityOptions = {}): string[] {
  const problems: string[] = [];
  if (articles.length !== expectedCount) problems.push(`expected ${expectedCount} articles, found ${articles.length}`);

  articles.forEach((article, index) => {
    const at = `article ${article.number}`;
    if (article.number !== index + 1) problems.push(`${at}: expected number ${index + 1} at this position`);
    // Both directions are checked: a lost heading and a heading where the text has none are parse errors.
    if (noHeadings ? article.path.length > 0 : article.path.length === 0) {
      problems.push(`${at}: ${noHeadings ? "unexpected heading" : "no heading"}`);
    }
    if (article.text === "") {
      problems.push(`${at}: empty`);
      return;
    }
    for (const line of article.text.split("\n")) {
      for (const check of CHECKS) {
        if (check.fails(line)) problems.push(`${at}: ${check.name}: ${line.slice(0, 60)}`);
      }
    }
  });
  return problems;
}
