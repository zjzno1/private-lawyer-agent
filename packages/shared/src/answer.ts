import { z } from "zod";

/** A stored article that an answer cites, with everything needed to check it by hand. */
export const SourceSchema = z.object({
  id: z.string(),
  /** E.g. "民法典第五百八十五条". */
  label: z.string(),
  lawTitle: z.string(),
  documentNumber: z.string(),
  path: z.array(z.string()),
  /** One line per printed paragraph. */
  text: z.string(),
  effectiveFrom: z.string(),
  /** First day the text no longer applies; null while in force. */
  effectiveTo: z.string().nullable(),
  sourceUrl: z.string(),
});
export type Source = z.infer<typeof SourceSchema>;

export const CitationSchema = z.object({
  sourceId: z.string(),
  /** E.g. "民法典第五百八十五条第二款". */
  label: z.string(),
  /** Found word for word in the text of the source. */
  quote: z.string(),
});
export type Citation = z.infer<typeof CitationSchema>;

export const AnswerSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("research"),
    /** The days whose law was searched. */
    asOf: z.array(z.string()),
    conclusion: z.string(),
    points: z.array(z.object({ text: z.string(), citations: z.array(CitationSchema).min(1) })),
    suggestions: z.array(z.string()),
    caveats: z.array(z.string()),
    /** Every source that a point cites, once. */
    sources: z.array(SourceSchema),
  }),
  z.object({ kind: z.literal("clarification"), questions: z.array(z.string()).min(1) }),
  /** Small talk, questions about the product, and topics outside its scope. */
  z.object({ kind: z.literal("notice"), text: z.string() }),
]);
export type Answer = z.infer<typeof AnswerSchema>;
export type ResearchAnswer = Extract<Answer, { kind: "research" }>;

/** The answer as plain text: sent back as conversation history, and used for copying. */
export function answerToText(answer: Answer): string {
  if (answer.kind === "notice") return answer.text;
  if (answer.kind === "clarification") return answer.questions.map((q, i) => `${i + 1}. ${q}`).join("\n");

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
