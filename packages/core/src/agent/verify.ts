import { parseArticleLabel } from "../law/article-number";
import type { Draft } from "./schemas";

/** The part of a retrieved article that verification needs. */
export interface VerifiableEvidence {
  ref: string;
  lawTitle: string;
  lawShortTitle: string;
  number: number;
  text: string;
}

export interface Issue {
  /** The part of the draft that has to change or go. */
  at: { section: "points" | "suggestions" | "caveats"; index: number } | { section: "conclusion" };
  message: string;
}

/** Shorter quotes such as "当事人" occur almost everywhere and prove nothing. */
const MIN_QUOTE_LENGTH = 6;

const NUMBER = "[一二三四五六七八九十百千零]+|\\d+";
const ARTICLE_MENTION = new RegExp(`(《[^》]{2,60}》)?第(${NUMBER})条(之[一二三四五六七八九十])?`, "g");
/** E.g. "（2020）京01民终1234号". No cases are stored, so a case number can only be made up. */
const CASE_NUMBER = /[（(]\d{4}[）)][^，。；\s]{1,20}?号/g;

/** Line breaks in statutes separate paragraphs and are lost when a model copies text. Nothing else may differ. */
const compact = (text: string) => text.replace(/\s/g, "");

/**
 * Checks a draft against the retrieved articles, with rules only. It proves that every quote exists and
 * that no article or case is made up. It does not prove that a quote supports the point it stands next to.
 */
export function verifyDraft(draft: Draft, evidence: readonly VerifiableEvidence[], userText: string): Issue[] {
  const byRef = new Map(evidence.map((e) => [e.ref, e]));
  const issues: Issue[] = [];

  draft.points.forEach((point, index) => {
    const at = { section: "points", index } as const;
    for (const { ref, quote } of point.citations) {
      const article = byRef.get(ref);
      if (!article) {
        issues.push({ at, message: `引用了不存在的材料 ${ref}` });
      } else if (compact(quote).length < MIN_QUOTE_LENGTH) {
        issues.push({ at, message: `${ref} 的引文太短：“${quote}”` });
      } else if (!compact(article.text).includes(compact(quote))) {
        issues.push({ at, message: `引文与 ${ref} 的原文不一致：“${quote}”` });
      }
    }
  });

  const checkProse = (text: string, at: Issue["at"]) => {
    for (const problem of findUnsupportedMentions(text, evidence, userText)) issues.push({ at, message: problem });
  };
  checkProse(draft.conclusion, { section: "conclusion" });
  draft.points.forEach((p, index) => checkProse(p.text, { section: "points", index }));
  draft.suggestions.forEach((s, index) => checkProse(s, { section: "suggestions", index }));
  draft.caveats.forEach((s, index) => checkProse(s, { section: "caveats", index }));
  return issues;
}

/**
 * Finds article and case numbers in free text that neither the evidence nor the user mentioned.
 * The user's own wording is allowed because "第三条" may be a clause of their contract.
 */
export function findUnsupportedMentions(
  text: string,
  evidence: readonly VerifiableEvidence[],
  userText: string,
): string[] {
  const problems: string[] = [];
  const userMentions = new Set([...userText.matchAll(ARTICLE_MENTION)].map((m) => toNumber(m[2])));

  for (const [mention, title, digits, inserted] of text.matchAll(ARTICLE_MENTION)) {
    const number = inserted ? null : toNumber(digits);
    const name = title?.slice(1, -1);
    const known =
      number !== null &&
      (evidence.some((e) => e.number === number && (!name || name === e.lawTitle || name === e.lawShortTitle)) ||
        userMentions.has(number));
    if (!known) problems.push(`正文提到了检索材料中没有的条文：“${mention}”`);
  }
  for (const [mention] of text.matchAll(CASE_NUMBER)) {
    if (!userText.includes(mention)) problems.push(`正文出现了无法核实的案号：“${mention}”`);
  }
  return problems;
}

function toNumber(digits: string | undefined): number | null {
  if (!digits) return null;
  return parseArticleLabel(`第${digits}条`);
}

/**
 * Removes everything that failed verification. A point goes as a whole, because its text relies on the
 * citation that failed. Returns undefined if the conclusion itself failed or nothing it rests on is left.
 */
export function pruneDraft(draft: Draft, issues: readonly Issue[]): Draft | undefined {
  if (issues.some((i) => i.at.section === "conclusion")) return undefined;
  const failed = (section: "points" | "suggestions" | "caveats", index: number) =>
    issues.some((i) => i.at.section === section && "index" in i.at && i.at.index === index);
  const points = draft.points.filter((_, i) => !failed("points", i));
  if (points.length === 0 && draft.points.length > 0) return undefined;
  return {
    ...draft,
    points,
    suggestions: draft.suggestions.filter((_, i) => !failed("suggestions", i)),
    caveats: draft.caveats.filter((_, i) => !failed("caveats", i)),
  };
}
