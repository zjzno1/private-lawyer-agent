export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * How much the model reasons before answering. "off" gives the fastest first token;
 * higher levels cost more output tokens and are meant for the analysis steps.
 */
export type Thinking = "off" | "low" | "high" | "max";

export interface ChatRequest {
  messages: ChatMessage[];
  /** Which configured model to use. Callers pick a role, never a vendor model name. */
  tier?: ModelTier;
  thinking?: Thinking;
  /** Ignored by some vendors while thinking is enabled. */
  temperature?: number;
  maxTokens?: number;
  /**
   * How long one attempt may take, overriding the provider's default. With thinking on, the time grows
   * with the output, so a call allowed a long answer needs a longer limit.
   */
  timeoutMs?: number;
  /** Ask the vendor to emit a syntactically valid JSON object. Field names still need validation. */
  json?: boolean;
  /** Aborting stops the upstream request, so no further tokens are generated or billed. */
  signal?: AbortSignal;
}

export type ModelTier = "main" | "fast";

/** "length" means the output was cut off: never parse or present it as a complete answer. */
export type FinishReason = "stop" | "length" | "content_filter";

export interface Usage {
  model: string;
  /** Total prompt tokens, including the cached part. */
  inputTokens: number;
  cachedInputTokens: number;
  /** Total completion tokens, including the reasoning part. */
  outputTokens: number;
  reasoningTokens: number;
  /** Upper-bound estimate from the local price table; null when the model is not listed. */
  estimatedCostUsd: number | null;
  latencyMs: number;
  /** Number of HTTP attempts, including retries. */
  attempts: number;
}

export interface ChatResult {
  text: string;
  finishReason: FinishReason;
  usage: Usage;
}

export type ChatChunk =
  /** The model is reasoning. The reasoning text itself stays inside the provider. */
  | { type: "thinking" }
  | { type: "text"; text: string }
  /** Always the last chunk. A stream that ends without it has failed. */
  | { type: "done"; finishReason: FinishReason; usage: Usage };

/** Everything the rest of the code knows about a model vendor. */
export interface LLMProvider {
  chat(req: ChatRequest): Promise<ChatResult>;
  stream(req: ChatRequest): AsyncIterable<ChatChunk>;
}
