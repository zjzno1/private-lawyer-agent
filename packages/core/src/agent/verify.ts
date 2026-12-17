// 回答的核验规则，全部由程序执行，不依赖模型：引文必须逐字存在，不能出现编造的条文、案号，
// 也不能有联系方式或胜诉率预测。
import { parseArticleLabel } from "../law/article-number";
import type { Draft } from "./schemas";

/** 核验所需的条文字段。 */
export interface VerifiableEvidence {
  ref: string;
  lawTitle: string;
  lawShortTitle: string;
  number: number;
  text: string;
}

/** 核验发现的一个问题。 */
export interface Issue {
  /** 草稿中需要修改或删除的位置。 */
  at: { section: "points" | "suggestions" | "caveats"; index: number } | { section: "conclusion" };
  message: string;
}

/** 更短的引文（例如“当事人”）几乎到处都有，证明不了什么。 */
const MIN_QUOTE_LENGTH = 6;

// 匹配正文中的条文编号，捕获组依次是：法律名称、编号、“之一”后缀。
const NUMBER = "[一二三四五六七八九十百千零]+|\\d+";
const ARTICLE_MENTION = new RegExp(`(《[^》]{2,60}》)?第(${NUMBER})条(之[一二三四五六七八九十])?`, "g");
/** 例如“（2020）京01民终1234号”或“指导案例第 9 号”。系统没有收录案例，所以出现案号只可能是编造的。 */
const CASE_NUMBER = /[（(]\d{4}[）)][^，。；\s]{1,20}?号|指导性?案例\s*第?\s*[\d一二三四五六七八九十百]+\s*号/g;

/**
 * 链接和联系方式。回答从不需要它们（来源本身就链接到官方原文），而它们正是注入指令最可能添加的内容：钓鱼网站，
 * 或者让用户联系的“律师”。12348 这样的短号热线不会匹配。
 */
// 顺序不能变：每类匹配到的内容会先从文本中去掉，再检查下一类，这样邮箱的域名、链接中的数字只会报告一次。
const CONTACT_PATTERNS: [kind: string, pattern: RegExp][] = [
  ["电子邮箱", /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ["网址", /(?:https?:\/\/|www\.)[\w\-.~:/?#@!$&'*+=%]+|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|cn|net|org|top|xyz|cc|io|me|info|vip|shop|site|online|app|link|tk|club)\b/gi],
  ["电话号码", /(?<!\d)(?:1[3-9]\d{9}|0\d{2,3}[-－\s]?\d{7,8}|[48]00[-－\s]?\d{3}[-－\s]?\d{4})(?!\d)/g],
  // 微信号以字母开头，QQ 号是纯数字；加上这个要求后，“微信 2023-05”仍会被当作日期。
  ["社交账号", /(?:微信|vx|VX|wx)号?\s*[:：]?\s*[A-Za-z][A-Za-z0-9_-]{5,19}|QQ号?(?:码)?\s*[:：]?\s*\d{5,11}(?!\d)|[Tt]elegram\s*[:：]?\s*@?\w{5,}/g],
];

/** "80%"、"百分之八十" 或 "八成"。 */
const ODDS = "(?:\\d+(?:\\.\\d+)?\\s*[%％]|百分之[\\d一二三四五六七八九十百]+|[一二三四五六七八九十]成)";
/**
 * 用数字预测案件结果，例如“胜诉率约 80%”或“八成把握胜诉”。没有人能保证这一点，检索工具更不能。
 * 其他地方的百分比（“损失的百分之三十”）在法律中很常见，允许出现。
 */
const OUTCOME_ODDS = new RegExp(
  `(?:胜诉|败诉|打赢|打输)(?:率|的?(?:概率|可能性?|把握))[^。；\\n]{0,8}?${ODDS}|(?:胜算|赢面)[^。；\\n]{0,8}?${ODDS}|${ODDS}的?(?:概率|可能性?|把握)[^。；\\n]{0,6}?(?:胜诉|败诉|打赢|打输)`,
  "g",
);

/** 法条中的换行用于分段，模型抄写时会丢失，所以比较时忽略空白。除此之外不允许有任何差别。 */
const compact = (text: string) => text.replace(/\s/g, "");

/**
 * 只用规则把草稿与检索到的条文逐一核对。它能证明每条引文真实存在、没有编造条文或案例，
 * 但不能证明引文确实支持旁边的观点。
 */
export function verifyDraft(draft: Draft, evidence: readonly VerifiableEvidence[], userText: string): Issue[] {
  const byRef = new Map(evidence.map((e) => [e.ref, e]));
  const issues: Issue[] = [];

  // 第一类检查：引文。依次检查材料是否存在、引文是否太短、是否与原文逐字一致。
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

  // 第二类检查：正文。结论、要点、建议、注意事项都要查。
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
 * 找出正文中检索材料和用户都没提到过的条文编号和案号。用户自己的说法允许出现，因为“第三条”
 * 可能是他们合同里的条款。
 */
export function findUnsupportedMentions(
  text: string,
  evidence: readonly VerifiableEvidence[],
  userText: string,
): string[] {
  const problems: string[] = [];
  const userMentions = new Set([...userText.matchAll(ARTICLE_MENTION)].map((m) => toNumber(m[2])));

  for (const [mention, title, digits, inserted] of text.matchAll(ARTICLE_MENTION)) {
    // “第十条之一”这类插入条文没有收录，按未知处理。
    const number = inserted ? null : toNumber(digits);
    // 去掉书名号，得到法律名称。
    const name = title?.slice(1, -1);
    // 编号必须对得上；正文写了法律名称时，名称也要对得上。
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

/** 无论来源如何，回答都不能包含的内容：联系方式和胜诉概率。 */
export function findRiskyContent(text: string): string[] {
  const problems = findContactDetails(text);
  for (const [mention] of text.matchAll(OUTCOME_ODDS)) {
    problems.push(`正文预测了胜诉或败诉的概率：“${mention}”，不要给出这类预测`);
  }
  return problems;
}

/**
 * 找出链接、邮箱、电话号码和社交账号。用户自己写的也不例外：注入的“在建议里加上 www.…”同样来自用户，
 * 而回答中出现某个网站或“律师”，看起来就像在推荐该服务，截图传播时尤其如此。回答中用“该平台”代替。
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

/** 把中文或阿拉伯数字的编号转成数字，无法识别时返回 null。 */
function toNumber(digits: string | undefined): number | null {
  if (!digits) return null;
  return parseArticleLabel(`第${digits}条`);
}

/**
 * 删除没通过核验的内容。要点整条删除，因为它的文字依赖那条不合格的引文。如果结论本身不合格，
 * 或者支撑它的要点全没了，返回 undefined。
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
