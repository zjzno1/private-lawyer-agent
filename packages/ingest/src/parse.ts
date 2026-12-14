import { parseArticleLabel } from "@pla/core/law";
import type { ArticleRecord } from "./manifest";

const CN = "[一二三四五六七八九十百千零]+";
const ARTICLE = new RegExp(`^(第${CN}条)(之${CN})? ?(.*)$`);

/** Heading patterns from the outermost level to the innermost. */
const HEADINGS: RegExp[] = [
  new RegExp(`^第${CN}编 ?.+$|^[总分附] ?则$`),
  new RegExp(`^第${CN}分编 ?.+$`),
  // Judicial interpretations number their parts "一、一般规定".
  new RegExp(`^第${CN}章 ?.+$|^${CN}、.+$`),
  // Judicial interpretations divide those parts into "（一）不动产抵押". Items inside an article look the
  // same but always end in punctuation (the quality check requires it), so a bare line is a heading.
  new RegExp(`^第${CN}节 ?.+$|^（${CN}）[^。；：，]+$`),
];

/** "第八章违约责任" and "总 则" are printed with varying spaces; store one form. */
function normalizeHeading(line: string): string {
  const compact = line.replace(/ /g, "");
  return compact.replace(new RegExp(`^(第${CN}(?:分编|编|章|节))`), "$1 ");
}

/**
 * Turns paragraphs into articles. Everything before the first article (title, table of contents,
 * preamble) is skipped, except that headings are tracked because the last ones apply to article 1.
 */
export function parseArticles(lines: string[], endMarker?: string): ArticleRecord[] {
  const articles: ArticleRecord[] = [];
  const headings: (string | undefined)[] = [];
  let current: { number: number; path: string[]; lines: string[] } | undefined;

  const flush = () => {
    if (current) articles.push({ number: current.number, path: current.path, text: current.lines.join("\n") });
    current = undefined;
  };

  for (const line of lines) {
    if (endMarker && current && line.startsWith(endMarker)) break;

    const article = ARTICLE.exec(line);
    if (article) {
      const [, label = "", inserted, text = ""] = article;
      const number = parseArticleLabel(label);
      if (number === null || inserted) throw new Error(`Unsupported article label: ${line.slice(0, 20)}`);
      flush();
      current = { number, path: headings.filter((h) => h !== undefined), lines: text ? [text] : [] };
      continue;
    }

    const level = HEADINGS.findIndex((pattern) => pattern.test(line));
    if (level >= 0) {
      flush();
      headings.length = level;
      headings[level] = normalizeHeading(line);
      continue;
    }

    current?.lines.push(line);
  }
  flush();
  return articles;
}
