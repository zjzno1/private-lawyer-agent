import { z } from "zod";
import { AnswerSchema } from "./answer";
import { StepSchema } from "./chat";

/**
 * 未登录时代表一个浏览器的密钥。知道它的人就能读取对话，所以通过 `Authorization: Bearer` 请求头传送，绝不放在
 * URL 中。已登录的会话优先。
 */
export const VisitorTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/);

/** 对话列表中的一项。 */
export const ConversationSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  updatedAt: z.iso.datetime(),
});
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;

/** `GET /api/v1/conversations` 的响应，最近的在前。 */
export const ConversationListSchema = z.object({
  conversations: z.array(ConversationSummarySchema),
  /** 多少天没有新问题，对话就会被删除。 */
  retentionDays: z.number().int(),
});
export type ConversationList = z.infer<typeof ConversationListSchema>;

/** 一个问题和它的回答。正在生成、生成失败或被停止时，回答为 null。 */
export const ConversationTurnSchema = z.object({
  question: z.string(),
  answer: AnswerSchema.nullable(),
  steps: z.array(StepSchema),
});
export type ConversationTurn = z.infer<typeof ConversationTurnSchema>;

/** `GET /api/v1/conversations/:id` 的响应。 */
export const ConversationSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  turns: z.array(ConversationTurnSchema),
});
export type Conversation = z.infer<typeof ConversationSchema>;
