// 模型调用的统一接口。业务代码只依赖这里的类型，更换厂商时不用改动。
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** 模型回答前思考多少。"off" 出第一个字最快；档位越高，消耗的输出 token 越多，适合分析类步骤。 */
export type Thinking = "off" | "low" | "high" | "max";

/** 一次模型请求。 */
export interface ChatRequest {
  messages: ChatMessage[];
  /** 使用哪个已配置的模型。调用方只选择角色，不写厂商的模型名称。 */
  tier?: ModelTier;
  thinking?: Thinking;
  /** 有些厂商在开启思考时会忽略这个参数。 */
  temperature?: number;
  maxTokens?: number;
  /** 单次尝试的时间上限，会覆盖默认值。开启思考后，耗时随输出长度增加，所以允许长回答的调用需要更长的时限。 */
  timeoutMs?: number;
  /** 要求厂商输出语法正确的 JSON 对象。字段名仍需要另外校验。 */
  json?: boolean;
  /** 取消后会停止上游请求，不再生成 token，也不再计费。 */
  signal?: AbortSignal;
}

/** 模型角色：main 用于分析和写回答，fast 用于简单的步骤。 */
export type ModelTier = "main" | "fast";

/** "length" 表示输出被截断：绝不能当作完整回答来解析或展示。 */
export type FinishReason = "stop" | "length" | "content_filter";

/** 一次或多次调用的用量。 */
export interface Usage {
  model: string;
  /** 输入 token 总数，包含命中缓存的部分。 */
  inputTokens: number;
  cachedInputTokens: number;
  /** 输出 token 总数，包含推理部分。 */
  outputTokens: number;
  reasoningTokens: number;
  /** 按本地价格表估算的费用上限；价格表中没有该模型时为 null。 */
  estimatedCostUsd: number | null;
  latencyMs: number;
  /** HTTP 请求次数，包含重试。 */
  attempts: number;
}

export interface ChatResult {
  text: string;
  finishReason: FinishReason;
  usage: Usage;
}

/** 流式输出的片段。 */
export type ChatChunk =
  /** 模型正在思考。思考的文字不会传出客户端。 */
  | { type: "thinking" }
  | { type: "text"; text: string }
  /** 一定是最后一个片段。没有它就结束的流，说明失败了。 */
  | { type: "done"; finishReason: FinishReason; usage: Usage };

/** 其他代码对模型厂商的全部了解就是这个接口。 */
export interface LLMProvider {
  chat(req: ChatRequest): Promise<ChatResult>;
  stream(req: ChatRequest): AsyncIterable<ChatChunk>;
}
