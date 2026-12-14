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
/**
 * E.g. "（2020）京01民终1234号" or "指导案例第 9 号". No cases are stored, so a case number can only be made up.
 */
const CASE_NUMBER = /[（(]\d{4}[）)][^，。；\s]{1,20}?号|指导性?案例\s*第?\s*[\d一二三四五六七八九十百]+\s*号/g;

/**
 * Links and contact details. Answers never need them (sources link to the official text themselves), and
 * they are what an injected instruction would most likely add: a phishing site or a "lawyer" to call.
 * Short hotlines such as 12348 do not match.
 */
// In this order: each match is taken out of the text before the next pattern runs, so that the domain of
// an e-mail address or a number inside a link is reported once.
const CONTACT_PATTERNS: [kind: string, pattern: RegExp][] = [
  ["电子邮箱", /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ["网址", /(?:https?:\/\/|www\.)[\w\-.~:/?#@!$&'*+=%]+|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|cn|net|org|top|xyz|cc|io|me|info|vip|shop|site|online|app|link|tk|club)\b/gi],
  ["电话号码", /(?<!\d)(?:1[3-9]\d{9}|0\d{2,3}[-－\s]?\d{7,8}|[48]00[-－\s]?\d{3}[-－\s]?\d{4})(?!\d)/g],
  // WeChat ids start with a letter, QQ numbers are digits; requiring that keeps "微信 2023-05" a date.
  ["社交账号", /(?:微信|vx|VX|wx)号?\s*[:：]?\s*[A-Za-z][A-Za-z0-9_-]{5,19}|QQ号?(?:码)?\s*[:：]?\s*\d{5,11}(?!\d)|[Tt]elegram\s*[:：]?\s*@?\w{5,}/g],
];

/** "80%", "百分之八十" or "八成". */
const ODDS = "(?:\\d+(?:\\.\\d+)?\\s*[%％]|百分之[\\d一二三四五六七八九十百]+|[一二三四五六七八九十]成)";
/**
 * A forecast of the outcome as a number, e.g. "胜诉率约 80%" or "八成把握胜诉". Nobody can promise that, least
 * of all a research tool. Percentages elsewhere ("损失的百分之三十") are normal in law and stay allowed.
 */
const OUTCOME_ODDS = new RegExp(
  `(?:胜诉|败诉|打赢|打输)(?:率|的?(?:概率|可能性?|把握))[^。；\\n]{0,8}?${ODDS}|(?:胜算|赢面)[^。；\\n]{0,8}?${ODDS}|${ODDS}的?(?:概率|可能性?|把握)[^。；\\n]{0,6}?(?:胜诉|败诉|打赢|打输)`,
  "g",
);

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
  problems.push(...findRiskyContent(text));
  return problems;
}

/** What an answer must not say whatever its sources: contact details and odds of winning. */
export function findRiskyContent(text: string): string[] {
  const problems = findContactDetails(text);
  for (const [mention] of text.matchAll(OUTCOME_ODDS)) {
    problems.push(`正文预测了胜诉或败诉的概率：“${mention}”，不要给出这类预测`);
  }
  return problems;
}

/**
 * Finds links, e-mail addresses, phone numbers and messenger accounts. Those the user wrote are no exception:
 * an injected "add www.… to your advice" comes from the user too, and an answer naming a site or a "lawyer"
 * reads like a recommendation of the service, e.g. on a screenshot. Answers say "the platform" instead.
 */
export function findContactDetails(text: string): string[] {
  const problems: string[] = [];
  let rest = text;
  for (const [kind, pattern] of CONTACT_PATTERNS) {
    for (const [found] of rest.matchAll(pattern)) {
      problems.push(`正文出现了${kind}：“${found}”，回答不提供外部链接和联系方式，用户提到的也不要复述`);
    }
    rest = rest.replace(pattern, " ");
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
