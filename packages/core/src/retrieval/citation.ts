import { parseArticleLabel } from "../law/article-number";

/** 一部法律的各种名称，用于识别用户点名的法律。 */
export interface LawName {
  id: string;
  title: string;
  shortTitle: string;
  aliases: string[];
}

/** 识别出的一条引用：哪部法律的第几条。 */
export interface ArticleCitation {
  lawId: string;
  number: number;
}

const NUMBER = "(?:[一二三四五六七八九十百千零]+|[1-9]\\d{0,3})";
// “之一”表示插入条文，是另外一条，暂不支持。
const ARTICLE = `第?${NUMBER}条(?!之[一二三四五六七八九十])`;
// 条后面可以跟“第二款”“第三项”等，也可以用顿号、“和”等连接多条。
const CLAUSE = `(?:第?${NUMBER}[款项])*`;
const SEPARATOR = "(?:、|,|，|和|与|及|以及|或|或者)";
/** 名称以“合同法”结尾，但并不是《合同法》的法律。 */
const OTHER_LAWS = "(?<!劳动|经济|技术)";

// 转义正则中的特殊字符。
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 找出“民法典第585条”或“《合同法》第九十三条、第九十四条”这样的引用。没有法律名称的条文编号会被忽略：
 * 猜测是哪部法律，可能会言之凿凿地给出错误的原文。
 */
export function findCitations(query: string, laws: readonly LawName[]): ArticleCitation[] {
  // 把全称、简称、别名都映射到法律 id。
  const ids = new Map(laws.flatMap((l) => [l.title, l.shortTitle, ...l.aliases].map((name) => [name, l.id] as const)));
  if (ids.size === 0) return [];
  // 长的名称排在前面，避免把“民法典合同编通则解释”认成“民法典”。
  const names = [...ids.keys()].sort((a, b) => b.length - a.length).map(escape);
  const pattern = new RegExp(
    `${OTHER_LAWS}(${names.join("|")})》?\\s*(${ARTICLE}${CLAUSE}(?:${SEPARATOR}${ARTICLE}${CLAUSE})*)`,
    "g",
  );

  // 以“法律 id:编号”为键去重。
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
