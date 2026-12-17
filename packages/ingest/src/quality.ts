import type { ArticleRecord } from "./manifest";

// 对每一行正文的检查，每一项对应一种常见的抓取或解析错误。
const CHECKS: { name: string; fails: (line: string) => boolean }[] = [
  { name: "web page residue", fails: (l) => /https?:|版权所有|责任编辑|ICP备|点击右键|打印本页/.test(l) },
  // 中文、全角标点、数字、大写字母（LPR）和 "%" 以外的字符，往往意味着编码有问题。
  { name: "unexpected character", fails: (l) => /[^一-鿿〇，。、；：？！（）《》〈〉“”‘’〔〕—…·0-9A-Z%]/.test(l) },
  { name: "missing closing punctuation", fails: (l) => !/[。；：]”?$/.test(l) },
  { name: "article label inside the text", fails: (l) => /[。；]第[一二三四五六七八九十百千零]+条(?![、和至的规第之（])/.test(l) },
];

export interface QualityOptions {
  /** 正文不分编章：标题路径必须为空，而不是必须存在。 */
  noHeadings?: boolean | undefined;
}

/** 返回发现的全部问题；空列表表示文本可以发布。 */
export function findProblems(articles: ArticleRecord[], expectedCount: number, { noHeadings = false }: QualityOptions = {}): string[] {
  const problems: string[] = [];
  if (articles.length !== expectedCount) problems.push(`expected ${expectedCount} articles, found ${articles.length}`);

  articles.forEach((article, index) => {
    const at = `article ${article.number}`;
    // 编号必须从 1 开始连续，缺条或重复都能发现。
    if (article.number !== index + 1) problems.push(`${at}: expected number ${index + 1} at this position`);
    // 两个方向都要检查：丢失了标题，以及本来没有标题却出现了标题，都是解析错误。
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
