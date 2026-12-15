import type { Source } from "@pla/shared";
import { formatArticleLabel } from "../law/index";
import type { Evidence, Retriever } from "./retriever";

/** An article as shown to people and to other programs: the text plus where it comes from and whether it applies. */
export interface ArticleView {
  id: string;
  /** For example "民法典第五百八十六条". */
  label: string;
  law: string;
  lawTitle: string;
  lawType: Evidence["lawType"];
  number: number;
  /** Chapters and sections, outermost first. */
  path: string[];
  text: string;
  /** Whether this version was in force on the day asked about. A repealed law can still be quoted. */
  inForce: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
  sourceUrl: string;
}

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

/** The form in which an answer shows an article it relies on. */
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
 * Finds one article named in `citation`, such as "民法典第586条" or "合同法第一百一十四条". Without a law
 * name nothing is returned: guessing the law would give the wrong text with full confidence.
 */
export async function lookupArticle(retriever: Retriever, citation: string, asOf: string): Promise<ArticleView | undefined> {
  const { evidence } = await retriever.search({ query: citation, asOf, limit: 5 });
  const cited = evidence.find((e) => e.match.cited);
  return cited ? toArticleView(cited) : undefined;
}

/** "exact": the quote appears word for word, ignoring white space. "unknown": the article was not found. */
export type QuoteVerdict = "exact" | "altered" | "unknown";

const withoutSpace = (text: string) => text.replace(/\s/g, "");

/** Checks a quote against the stored text of the article it claims to come from. */
export async function verifyQuote(
  retriever: Retriever,
  { citation, quote, asOf }: { citation: string; quote: string; asOf: string },
): Promise<{ verdict: QuoteVerdict; article?: Evidence }> {
  const { evidence } = await retriever.search({ query: citation, asOf, limit: 5 });
  const cited = evidence.filter((e) => e.match.cited);
  if (cited.length === 0) return { verdict: "unknown" };
  // A citation may name several articles; the quote has to come from one of them.
  const source = quote.trim() ? cited.find((e) => withoutSpace(e.text).includes(withoutSpace(quote))) : undefined;
  return { verdict: source ? "exact" : "altered", article: source ?? cited[0] };
}
