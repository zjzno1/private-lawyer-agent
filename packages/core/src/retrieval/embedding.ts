import OpenAI from "openai";
import type { Env } from "../config/index";
import { LLMError, toLLMError } from "../llm/errors";
import { waitBeforeRetry } from "../llm/retry";

/** 把文字转换为向量的接口。 */
export interface Embedder {
  readonly model: string;
  /** 每段文字返回一个长度为 1 的向量，顺序与输入一致。 */
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
}

export interface EmbedderOptions {
  baseURL: string;
  /** 本地 Ollama 不需要。 */
  apiKey?: string | undefined;
  model: string;
  dimension: number;
  timeoutMs?: number;
  maxRetries?: number;
  /** 供测试替换网络请求。 */
  fetch?: typeof globalThis.fetch;
}

// 每次请求最多处理多少段文字。
const BATCH_SIZE = 32;

/** 适用于任何兼容 OpenAI 的向量接口，例如本机的 Ollama。 */
export function createEmbedder(options: EmbedderOptions): Embedder {
  const { model, dimension, maxRetries = 2 } = options;
  const client = new OpenAI({
    baseURL: options.baseURL,
    // Ollama 不检查密钥，但 SDK 没有密钥就无法启动。
    apiKey: options.apiKey ?? "unused",
    maxRetries: 0,
    timeout: options.timeoutMs ?? 30_000,
    logLevel: "off",
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  // 处理一批文字，失败时重试。
  async function embedBatch(input: string[], signal?: AbortSignal): Promise<number[][]> {
    for (let attempt = 0; ; attempt++) {
      try {
        // 不指定 "float" 时，SDK 会请求 base64 格式，而不是所有兼容服务都支持它。
        const res = await client.embeddings.create({ model, input, encoding_format: "float" }, { signal });
        // 返回顺序没有保证，按 index 排回输入顺序。
        const vectors = [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
        if (vectors.length !== input.length || vectors.some((v) => v.length !== dimension)) {
          throw new LLMError("bad_request", `Embedding model "${model}" did not return ${dimension}-dimension vectors`);
        }
        return vectors.map(normalize);
      } catch (err) {
        await waitBeforeRetry(toEmbeddingError(err, options.baseURL), attempt, maxRetries, signal);
      }
    }
  }

  return {
    model,
    async embed(texts, signal) {
      const vectors: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH_SIZE) {
        vectors.push(...(await embedBatch(texts.slice(i, i + BATCH_SIZE), signal)));
      }
      return vectors;
    },
  };
}

/** 错误代码与模型客户端相同，但消息会指明真正出错的是向量服务。 */
function toEmbeddingError(err: unknown, baseURL: string): LLMError {
  if (err instanceof LLMError) return err;
  const { code, status, retryAfterMs } = toLLMError(err);
  return new LLMError(code, `Embedding request to ${baseURL} failed (${code})`, { cause: err, status, retryAfterMs });
}

/** 把向量缩放到长度为 1。归一化之后，余弦相似度就等于点积。 */
function normalize(vector: number[]): number[] {
  const length = Math.hypot(...vector);
  if (!(length > 0)) throw new LLMError("bad_request", "Embedding model returned an empty vector");
  return vector.map((x) => x / length);
}

/** 根据环境变量创建向量客户端。 */
export function createEmbedderFromEnv(env: Env): Embedder {
  return createEmbedder({
    baseURL: env.EMBEDDING_BASE_URL,
    apiKey: env.EMBEDDING_API_KEY,
    model: env.EMBEDDING_MODEL,
    dimension: env.EMBEDDING_DIMENSION,
  });
}
