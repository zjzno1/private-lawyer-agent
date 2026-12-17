import type { Source } from "@pla/shared";
import { formatArticleLabel } from "../law/index";
import type { Evidence, Retriever } from "./retriever";

/** 展示给用户或提供给其他程序的条文：原文、出处，以及是否适用。 */
export interface ArticleView {
  id: string;
  /** 例如“民法典第五百八十六条”。 */
  label: string;
  law: string;
  lawTitle: string;
  lawType: Evidence["lawType"];
  number: number;
  /** 所属的编、章、节，从外到内排列。 */
  path: string[];
  text: string;
  /** 这个版本在所查日期是否有效。已废止的法律仍然可以引用。 */
  inForce: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
  sourceUrl: string;
}

/** 把检索结果转换为 ArticleView，去掉内部字段。 */
export function toArticleView(e: Evidence): ArticleView {
  return {
    id: e.id,
    label: `${e.lawShortTitle}${formatArticleLabel(e.number)}`,
    law: e.lawShortTitle,
    lawTitle: e.lawTitle,
    lawType: e.lawType,
    number: e.number,
    path: e.path,
    text: e.text,
    inForce: e.inForce,
    effectiveFrom: e.effectiveFrom,
    effectiveTo: e.effectiveTo,
    sourceUrl: e.sourceUrl,
  };
}

/** 回答中展示所依据条文的格式。 */
export function toSource(e: Evidence): Source {
  return {
    id: e.id,
    label: `${e.lawShortTitle}${formatArticleLabel(e.number)}`,
    lawTitle: e.lawTitle,
    documentNumber: e.documentNumber,
    path: e.path,
    text: e.text,
    effectiveFrom: e.effectiveFrom,
    effectiveTo: e.effectiveTo,
    sourceUrl: e.sourceUrl,
  };
}

/**
 * 查找 `citation` 中点名的一条，例如“民法典第586条”或“合同法第一百一十四条”。没有法律名称时不返回任何内容：
 * 猜测是哪部法律，可能会言之凿凿地给出错误的原文。
 */
export async function lookupArticle(retriever: Retriever, citation: string, asOf: string): Promise<ArticleView | undefined> {
  const { evidence } = await retriever.search({ query: citation, asOf, limit: 5 });
  const cited = evidence.find((e) => e.match.cited);
  return cited ? toArticleView(cited) : undefined;
}

/** "exact"：引文逐字出现（忽略空白）。"altered"：条文存在，但引文与原文不一致。"unknown"：没有找到条文。 */
export type QuoteVerdict = "exact" | "altered" | "unknown";

const withoutSpace = (text: string) => text.replace(/\s/g, "");

/** 把引文与它声称来自的条文原文进行核对。 */
export async function verifyQuote(
  retriever: Retriever,
  { citation, quote, asOf }: { citation: string; quote: string; asOf: string },
): Promise<{ verdict: QuoteVerdict; article?: Evidence }> {
  const { evidence } = await retriever.search({ query: citation, asOf, limit: 5 });
  const cited = evidence.filter((e) => e.match.cited);
  if (cited.length === 0) return { verdict: "unknown" };
  // 一次可能点名多条，引文必须来自其中一条。
  const source = quote.trim() ? cited.find((e) => withoutSpace(e.text).includes(withoutSpace(quote))) : undefined;
  return { verdict: source ? "exact" : "altered", article: source ?? cited[0] };
}
