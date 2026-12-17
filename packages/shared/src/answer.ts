// 回答的数据结构，由后端生成，网页端使用，两边共用同一份定义。
import { z } from "zod";

/** 回答引用的一条条文，包含人工核对所需的全部信息。 */
export const SourceSchema = z.object({
  id: z.string(),
  /** 例如“民法典第五百八十五条”。 */
  label: z.string(),
  lawTitle: z.string(),
  documentNumber: z.string(),
  path: z.array(z.string()),
  /** 法条中的每一段占一行。 */
  text: z.string(),
  effectiveFrom: z.string(),
  /** 不再适用的第一天；仍然有效时为 null。 */
  effectiveTo: z.string().nullable(),
  sourceUrl: z.string(),
});
export type Source = z.infer<typeof SourceSchema>;

/** 一条引用：指向哪条来源，引用了哪句原文。 */
export const CitationSchema = z.object({
  sourceId: z.string(),
  /** 例如“民法典第五百八十五条第二款”。 */
  label: z.string(),
  /** 能在来源原文中逐字找到。 */
  quote: z.string(),
});
export type Citation = z.infer<typeof CitationSchema>;

/** 回答分三种：research 法律分析、clarification 追问、notice 普通说明。 */
export const AnswerSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("research"),
    /** 按哪些日期的法律进行检索。 */
    asOf: z.array(z.string()),
    conclusion: z.string(),
    points: z.array(z.object({ text: z.string(), citations: z.array(CitationSchema).min(1) })),
    suggestions: z.array(z.string()),
    caveats: z.array(z.string()),
    /** 要点引用过的全部来源，每条只列一次。 */
    sources: z.array(SourceSchema),
  }),
  z.object({ kind: z.literal("clarification"), questions: z.array(z.string()).min(1) }),
  /** 寒暄、关于本产品的问题，以及超出范围的话题。 */
  z.object({ kind: z.literal("notice"), text: z.string() }),
]);
export type Answer = z.infer<typeof AnswerSchema>;
export type ResearchAnswer = Extract<Answer, { kind: "research" }>;

/** 回答的纯文本形式：作为对话历史发回给模型，也用于复制。 */
export function answerToText(answer: Answer): string {
  if (answer.kind === "notice") return answer.text;
  if (answer.kind === "clarification") return answer.questions.map((q, i) => `${i + 1}. ${q}`).join("\n");

  // 没有内容的部分连标题一起省略。
  const list = (title: string, items: string[]) =>
    items.length > 0 ? [`${title}：\n${items.map((item) => `- ${item}`).join("\n")}`] : [];
  return [
    `结论：${answer.conclusion}`,
    ...list(
      "分析",
      answer.points.map((p) => `${p.text}（${p.citations.map((c) => `${c.label}：“${c.quote}”`).join("；")}）`),
    ),
    ...list("建议", answer.suggestions),
    ...list("注意", answer.caveats),
  ].join("\n\n");
}
