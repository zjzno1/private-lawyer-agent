import { z } from "zod";
import { AnswerSchema } from "./answer";
import { StepSchema } from "./chat";

/**
 * Secret that stands for one browser when nobody is logged in. Whoever knows it can read the conversations,
 * so it travels in the `Authorization: Bearer` header, never in a URL. A logged-in session takes precedence.
 */
export const VisitorTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/);

export const ConversationSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  updatedAt: z.iso.datetime(),
});
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;

/** Response of `GET /api/v1/conversations`, most recent first. */
export const ConversationListSchema = z.object({
  conversations: z.array(ConversationSummarySchema),
  /** Days without a new question after which a conversation is deleted. */
  retentionDays: z.number().int(),
});
export type ConversationList = z.infer<typeof ConversationListSchema>;

/** A question and its answer. The answer is null while it is being written, or if that failed or was stopped. */
export const ConversationTurnSchema = z.object({
  question: z.string(),
  answer: AnswerSchema.nullable(),
  steps: z.array(StepSchema),
});
export type ConversationTurn = z.infer<typeof ConversationTurnSchema>;

/** Response of `GET /api/v1/conversations/:id`. */
export const ConversationSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  turns: z.array(ConversationTurnSchema),
});
export type Conversation = z.infer<typeof ConversationSchema>;
