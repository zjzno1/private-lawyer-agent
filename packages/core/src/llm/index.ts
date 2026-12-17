import { requireLlmApiKey, type Env } from "../config/index";
import { OpenAICompatibleProvider } from "./openai-compatible";
import type { LLMProvider } from "./types";

export { LLMError, type LLMErrorCode } from "./errors";
export { FakeProvider, type FakeReply } from "./fake";
export { OpenAICompatibleProvider, type LLMVendor, type OpenAICompatibleOptions } from "./openai-compatible";
export { structuredOutput, type StructuredOptions, type StructuredResult } from "./structured";
export type * from "./types";
export { addUsage } from "./usage";

/** 根据环境变量创建模型客户端。传了 `apiKey` 就用它代替配置的密钥，地址始终来自配置。其他模块只依赖 LLMProvider 接口。 */
export function createLLMProvider(env: Env, apiKey = requireLlmApiKey(env)): LLMProvider {
  return new OpenAICompatibleProvider({
    vendor: env.LLM_VENDOR,
    baseURL: env.LLM_BASE_URL,
    apiKey,
    models: { main: env.LLM_MODEL, fast: env.LLM_FAST_MODEL },
    timeoutMs: env.LLM_TIMEOUT_MS,
    maxRetries: env.LLM_MAX_RETRIES,
  });
}
