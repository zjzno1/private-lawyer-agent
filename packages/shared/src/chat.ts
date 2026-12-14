import { z } from "zod";
import { AnswerSchema, type Answer } from "./answer";

export const CHAT_LIMITS = { maxUserChars: 8_000 } as const;

/** One message as the agent sees it. Built by the server from stored turns, never taken from a client. */
export type ChatTurn =
  | { role: "user"; content: string }
  /** `kind` tells what the answer was. After a clarification the next turn must not ask again. */
  | { role: "assistant"; content: string; kind?: Answer["kind"] };

/** Body of `POST /api/v1/chat`. The server keeps the history; the client sends only what is new. */
export const ChatBodySchema = z.union([
  z.strictObject({
    /** Omitted to start a new conversation. */
    conversationId: z.uuid().optional(),
    content: z
      .string()
      // PostgreSQL cannot store NUL characters.
      .transform((text) => text.replaceAll("\0", "").trim())
      .pipe(z.string().min(1).max(CHAT_LIMITS.maxUserChars)),
  }),
  /** Answers the last question again, after a failure or a stop. */
  z.strictObject({ conversationId: z.uuid(), retry: z.literal(true) }),
]);
export type ChatBody = z.infer<typeof ChatBodySchema>;

export const ApiErrorCodeSchema = z.enum([
  "invalid_request",
  "unauthorized",
  "rate_limited",
  "not_found",
  "internal_error",
  "llm_not_configured",
  "llm_busy",
  "llm_timeout",
  "llm_unavailable",
  "context_too_long",
  "search_unavailable",
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorSchema = z.object({
  code: ApiErrorCodeSchema,
  message: z.string(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

/** Progress of one run. Steps may repeat: another search, or a revision after a failed check. */
export const StepSchema = z.discriminatedUnion("name", [
  z.object({ name: z.literal("understand") }),
  z.object({ name: z.literal("search"), queries: z.array(z.string()), asOf: z.array(z.string()) }),
  z.object({ name: z.literal("analyze"), articles: z.number().int() }),
  z.object({ name: z.literal("verify") }),
  z.object({ name: z.literal("revise"), problems: z.number().int() }),
]);
export type Step = z.infer<typeof StepSchema>;

/**
 * Payload of each SSE `data:` line. `start` means that the question is stored. A stream is complete only if it ends with `done` or `error`;
 * a connection that closes without either was interrupted. The answer arrives as a whole, because its
 * citations can only be checked once it is written.
 */
export const ChatEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start"), conversationId: z.uuid() }),
  z.object({ type: z.literal("step"), step: StepSchema }),
  z.object({ type: z.literal("answer"), answer: AnswerSchema }),
  z.object({
    type: z.literal("done"),
    /** Absent if the answer had already been stored and no model was called. */
    usage: z.object({ inputTokens: z.number(), outputTokens: z.number(), latencyMs: z.number() }).optional(),
  }),
  z.object({ type: z.literal("error"), error: ApiErrorSchema }),
]);
export type ChatEvent = z.infer<typeof ChatEventSchema>;
