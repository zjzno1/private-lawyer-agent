import { z } from "zod";
import { AnswerSchema, type Answer } from "./answer";

export const CHAT_LIMITS = { maxUserChars: 8_000 } as const;

/**
 * 屏幕上看不见、但模型仍会读到的字符，粘贴的文字可能借此夹带隐藏指令：换行和制表符以外的控制字符（其中 NUL
 * 也无法存储）、软连字符、零宽空格、方向控制符、字节顺序标记、Unicode 标签字符（U+E0000-E007F，可以拼出 ASCII
 * 文字），以及变体选择符 U+E0100-E01EF（可以编码任意字节）。保留零宽连接符和 U+FE00-FE0F，因为表情符号需要它们。
 */
const INVISIBLE =
  // 这个字符类是有意逐个列出的，下面两条规则警告的正是这一点。
  // eslint-disable-next-line no-control-regex, no-misleading-character-class
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

/** 去掉上述不可见字符。 */
export const removeInvisible = (text: string): string => text.replace(INVISIBLE, "");

/** Agent 看到的一条消息。由服务端根据保存的对话生成，绝不采用客户端传来的内容。 */
export type ChatTurn =
  | { role: "user"; content: string }
  /** `kind` 说明当时的回答属于哪一种。追问之后的下一轮不能再次追问。 */
  | { role: "assistant"; content: string; kind?: Answer["kind"] };

/** `POST /api/v1/chat` 的请求体。历史由服务端保存，客户端只发送新内容。 */
export const ChatBodySchema = z.union([
  z.strictObject({
    /** 省略时开始一个新对话。 */
    conversationId: z.uuid().optional(),
    content: z
      .string()
      // 先去掉不可见字符和首尾空白，再检查长度。
      .transform((text) => removeInvisible(text).trim())
      .pipe(z.string().min(1).max(CHAT_LIMITS.maxUserChars)),
  }),
  /** 失败或停止之后，重新回答最后一个问题。 */
  z.strictObject({ conversationId: z.uuid(), retry: z.literal(true) }),
]);
export type ChatBody = z.infer<typeof ChatBodySchema>;

/** `POST /api/v1/chat` 里放提问者自带模型密钥的请求头。 */
export const API_KEY_HEADER = "X-LLM-API-Key";
/** 各家格式不同，只检查能不能放进请求头。 */
export const ApiKeySchema = z.string().trim().regex(/^[\x21-\x7e]{8,256}$/);

/** `GET /api/v1/model` 的响应：由哪个模型回答，提问者是否必须自带密钥。 */
export const ModelInfoSchema = z.object({
  model: z.string(),
  /** 密钥发往的主机，例如 "api.deepseek.com"。 */
  host: z.string(),
  /** 服务器没有自己的密钥时为 true。 */
  keyRequired: z.boolean(),
});
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

/** 接口的全部错误代码，网页端据此决定如何提示。 */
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

/** 一次运行的进度。步骤可能重复：再次检索，或核验不通过后修改。 */
export const StepSchema = z.discriminatedUnion("name", [
  z.object({ name: z.literal("understand") }),
  z.object({ name: z.literal("search"), queries: z.array(z.string()), asOf: z.array(z.string()) }),
  z.object({ name: z.literal("analyze"), articles: z.number().int() }),
  z.object({ name: z.literal("verify") }),
  z.object({ name: z.literal("revise"), problems: z.number().int() }),
]);
export type Step = z.infer<typeof StepSchema>;

/**
 * 每一行 SSE `data:` 的内容。`start` 表示问题已经保存。只有以 `done` 或 `error` 结尾的流才算完整；
 * 两者都没有就关闭的连接，说明被中断了。回答是一次性整体送达的，因为要写完之后才能核对引文。
 */
export const ChatEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start"), conversationId: z.uuid() }),
  z.object({ type: z.literal("step"), step: StepSchema }),
  z.object({ type: z.literal("answer"), answer: AnswerSchema }),
  z.object({
    type: z.literal("done"),
    /** 如果回答之前已经保存、没有调用模型，则没有这个字段。 */
    usage: z.object({ inputTokens: z.number(), outputTokens: z.number(), latencyMs: z.number() }).optional(),
  }),
  z.object({ type: z.literal("error"), error: ApiErrorSchema }),
]);
export type ChatEvent = z.infer<typeof ChatEventSchema>;
