import { z } from "zod";

export const CHAT_LIMITS = {
  maxMessages: 40,
  maxUserChars: 8_000,
  /** Assistant turns are replayed by the client, so they need a limit too. */
  maxAssistantChars: 40_000,
} as const;

export const ChatTurnSchema = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), content: z.string().trim().min(1).max(CHAT_LIMITS.maxUserChars) }),
  z.object({ role: z.literal("assistant"), content: z.string().trim().min(1).max(CHAT_LIMITS.maxAssistantChars) }),
]);
export type ChatTurn = z.infer<typeof ChatTurnSchema>;

/** Body of `POST /api/v1/chat`. The server is stateless: the client sends the whole conversation. */
export const ChatBodySchema = z.object({
  messages: z
    .array(ChatTurnSchema)
    .min(1)
    .max(CHAT_LIMITS.maxMessages)
    .refine((m) => m.at(-1)?.role === "user", "The last message must come from the user"),
});
export type ChatBody = z.infer<typeof ChatBodySchema>;

export const ApiErrorCodeSchema = z.enum([
  "invalid_request",
  "not_found",
  "internal_error",
  "llm_not_configured",
  "llm_busy",
  "llm_timeout",
  "llm_unavailable",
  "context_too_long",
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorSchema = z.object({
  code: ApiErrorCodeSchema,
  message: z.string(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

/**
 * Payload of each SSE `data:` line. A stream is complete only if it ends with `done` or `error`;
 * a connection that closes without either was interrupted.
 */
export const ChatEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start") }),
  z.object({ type: z.literal("thinking") }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({
    type: z.literal("done"),
    finishReason: z.enum(["stop", "length", "content_filter"]),
    usage: z.object({ inputTokens: z.number(), outputTokens: z.number(), latencyMs: z.number() }),
  }),
  z.object({ type: z.literal("error"), error: ApiErrorSchema }),
]);
export type ChatEvent = z.infer<typeof ChatEventSchema>;
