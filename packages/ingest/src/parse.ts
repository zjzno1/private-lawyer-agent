import { parseArticleLabel } from "@pla/core/law";
import type { ArticleRecord } from "./manifest";

// 中文数字；条文的开头形如“第五百条 正文”。
const CN = "[一二三四五六七八九十百千零]+";
const ARTICLE = new RegExp(`^(第${CN}条)(之${CN})? ?(.*)$`);

/** 各级标题的格式，从最外层到最内层。 */
const HEADINGS: RegExp[] = [
  new RegExp(`^第${CN}编 ?.+$|^[总分附] ?则$`),
  new RegExp(`^第${CN}分编 ?.+$`),
  // 司法解释用“一、一般规定”这样的编号划分各部分。
  new RegExp(`^第${CN}章 ?.+$|^${CN}、.+$`),
  // 司法解释再用“（一）不动产抵押”细分这些部分。条文中的“项”看起来一样，
  // 但总是以标点结尾（质量检查会要求这一点），所以没有标点的单独一行就是标题。
  new RegExp(`^第${CN}节 ?.+$|^（${CN}）[^。；：，]+$`),
];

/** “第八章违约责任”和“总 则”中的空格各处不一，统一成一种形式保存。 */
function normalizeHeading(line: string): string {
  const compact = line.replace(/ /g, "");
  return compact.replace(new RegExp(`^(第${CN}(?:分编|编|章|节))`), "$1 ");
}

/**
 * 把段落转换为条文。第一条之前的内容（标题、目录、序言）都会跳过，但仍会记录各级标题，
 * 因为最后出现的标题适用于第一条。
 */
export function parseArticles(lines: string[], endMarker?: string): ArticleRecord[] {
  const articles: ArticleRecord[] = [];
  const headings: (string | undefined)[] = [];
  let current: { number: number; path: string[]; lines: string[] } | undefined;

  // 保存正在累积的条文。
  const flush = () => {
    if (current) articles.push({ number: current.number, path: current.path, text: current.lines.join("\n") });
    current = undefined;
  };

  for (const line of lines) {
    if (endMarker && current && line.startsWith(endMarker)) break;

    // 情况一：新条文的开头。
    const article = ARTICLE.exec(line);
    if (article) {
      const [, label = "", inserted, text = ""] = article;
      const number = parseArticleLabel(label);
      if (number === null || inserted) throw new Error(`Unsupported article label: ${line.slice(0, 20)}`);
      flush();
      current = { number, path: headings.filter((h) => h !== undefined), lines: text ? [text] : [] };
      continue;
    }

    // 情况二：标题。进入新标题后，更内层的旧标题就不再适用，用截断数组的方式清除。
    const level = HEADINGS.findIndex((pattern) => pattern.test(line));
    if (level >= 0) {
      flush();
      headings.length = level;
      headings[level] = normalizeHeading(line);
      continue;
    }

    // 情况三：当前条文的后续段落。
    current?.lines.push(line);
  }
  flush();
  return articles;
}
