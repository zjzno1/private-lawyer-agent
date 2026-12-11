import { parseArticleLabel } from "../law/article-number";

export interface LawName {
  id: string;
  title: string;
  shortTitle: string;
  aliases: string[];
}

export interface ArticleCitation {
  lawId: string;
  number: number;
}

const NUMBER = "(?:[一二三四五六七八九十百千零]+|[1-9]\\d{0,3})";
// "之一" marks an inserted article, which is a different article and not supported.
const ARTICLE = `第?${NUMBER}条(?!之[一二三四五六七八九十])`;
const CLAUSE = `(?:第?${NUMBER}[款项])*`;
const SEPARATOR = "(?:、|,|，|和|与|及|以及|或|或者)";
/** Laws whose names end in "合同法" but are not the Contract Law. */
const OTHER_LAWS = "(?<!劳动|经济|技术)";

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Finds citations such as "民法典第585条" or "《合同法》第九十三条、第九十四条". An article number
 * without a law name is ignored: guessing the law would return the wrong text with full confidence.
 */
export function findCitations(query: string, laws: readonly LawName[]): ArticleCitation[] {
  const ids = new Map(laws.flatMap((l) => [l.title, l.shortTitle, ...l.aliases].map((name) => [name, l.id] as const)));
  if (ids.size === 0) return [];
  // Longest first, so "民法典合同编通则解释" is not read as "民法典".
  const names = [...ids.keys()].sort((a, b) => b.length - a.length).map(escape);
  const pattern = new RegExp(
    `${OTHER_LAWS}(${names.join("|")})》?\\s*(${ARTICLE}${CLAUSE}(?:${SEPARATOR}${ARTICLE}${CLAUSE})*)`,
    "g",
  );

  const found = new Map<string, ArticleCitation>();
  for (const [, name = "", list = ""] of query.matchAll(pattern)) {
    const lawId = ids.get(name);
    if (!lawId) continue;
    for (const [label] of list.matchAll(new RegExp(ARTICLE, "g"))) {
      const number = parseArticleLabel(label.startsWith("第") ? label : `第${label}`);
      if (number !== null) found.set(`${lawId}:${number}`, { lawId, number });
    }
  }
  return [...found.values()];
}
