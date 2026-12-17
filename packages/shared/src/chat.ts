import { z } from "zod";
import { AnswerSchema, type Answer } from "./answer";

export const CHAT_LIMITS = { maxUserChars: 8_000 } as const;

/**
 * Characters that are invisible on screen but still read by a model, so that pasted text could carry hidden
 * instructions: control characters other than line breaks and tabs (NUL also cannot be stored), the soft
 * hyphen, zero-width spaces, directional controls, the byte order mark, Unicode tags (U+E0000-E007F, which
 * can spell out ASCII text) and the variation selectors U+E0100-E01EF (which can encode arbitrary bytes).
 * The zero-width joiner and U+FE00-FE0F stay: emoji need them.
 */
const INVISIBLE =
  // The class lists exactly these characters on purpose; that is what both rules warn about.
  // eslint-disable-next-line no-control-regex, no-misleading-character-class
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

export const removeInvisible = (text: string): string => text.replace(INVISIBLE, "");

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
      .transform((text) => removeInvisible(text).trim())
      .pipe(z.string().min(1).max(CHAT_LIMITS.maxUserChars)),
  }),
  /** Answers the last question again, after a failure or a stop. */
  z.strictObject({ conversationId: z.uuid(), retry: z.literal(true) }),
]);
export type ChatBody = z.infer<typeof ChatBodySchema>;

/** Header of `POST /api/v1/chat` with the asker's own model API key. */
export const API_KEY_HEADER = "X-LLM-API-Key";
/** Vendors use different formats, so only what can stand in a header is checked. */
export const ApiKeySchema = z.string().trim().regex(/^[\x21-\x7e]{8,256}$/);

/** Response of `GET /api/v1/model`: which model answers, and whether the asker has to bring a key. */
export const ModelInfoSchema = z.object({
  model: z.string(),
  /** Host the key is sent to, e.g. "api.deepseek.com". */
  host: z.string(),
  /** True if the server has no key of its own. */
  keyRequired: z.boolean(),
});
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

export const ApiErrorCodeSchema = z.enum([
  "invalid_request",
  "unauthorized",
  "forbidden",
  "conflict",
  "rate_limited",
  "not_found",
  "internal_error",
  "llm_not_configured",
  "api_key_invalid",
  "api_key_no_balance",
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
