import OpenAI from "openai";
import type { Env } from "../config/index";
import { LLMError, toLLMError } from "../llm/errors";
import { waitBeforeRetry } from "../llm/retry";

export interface Embedder {
  readonly model: string;
  /** Returns one unit-length vector per text, in the same order. */
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
}

export interface EmbedderOptions {
  baseURL: string;
  /** Not needed for a local Ollama. */
  apiKey?: string | undefined;
  model: string;
  dimension: number;
  timeoutMs?: number;
  maxRetries?: number;
  /** Test seam. */
  fetch?: typeof globalThis.fetch;
}

const BATCH_SIZE = 32;

/** Works with any OpenAI-compatible embeddings endpoint, e.g. a local Ollama. */
export function createEmbedder(options: EmbedderOptions): Embedder {
  const { model, dimension, maxRetries = 2 } = options;
  const client = new OpenAI({
    baseURL: options.baseURL,
    // Ollama ignores the key, but the SDK refuses to start without one.
    apiKey: options.apiKey ?? "unused",
    maxRetries: 0,
    timeout: options.timeoutMs ?? 30_000,
    logLevel: "off",
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  async function embedBatch(input: string[], signal?: AbortSignal): Promise<number[][]> {
    for (let attempt = 0; ; attempt++) {
      try {
        // Without "float" the SDK asks for base64, which not every compatible server supports.
        const res = await client.embeddings.create({ model, input, encoding_format: "float" }, { signal });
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

/** Same error codes as the LLM client, but the message names the service that actually failed. */
function toEmbeddingError(err: unknown, baseURL: string): LLMError {
  if (err instanceof LLMError) return err;
  const { code, status, retryAfterMs } = toLLMError(err);
  return new LLMError(code, `Embedding request to ${baseURL} failed (${code})`, { cause: err, status, retryAfterMs });
}

function normalize(vector: number[]): number[] {
  const length = Math.hypot(...vector);
  if (!(length > 0)) throw new LLMError("bad_request", "Embedding model returned an empty vector");
  return vector.map((x) => x / length);
}

export function createEmbedderFromEnv(env: Env): Embedder {
  return createEmbedder({
    baseURL: env.EMBEDDING_BASE_URL,
    apiKey: env.EMBEDDING_API_KEY,
    model: env.EMBEDDING_MODEL,
    dimension: env.EMBEDDING_DIMENSION,
  });
}
