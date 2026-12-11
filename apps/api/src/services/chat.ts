import { AgentTimeoutError, type Agent } from "@pla/core/agent";
import { LLMError, type LLMErrorCode } from "@pla/core/llm";
import { IndexNotReadyError } from "@pla/core/retrieval";
import type { ApiError, ChatBody, ChatEvent } from "@pla/shared";

export interface ChatService {
  /** Never throws: failures are reported as a final `error` event. */
  stream(body: ChatBody, signal: AbortSignal): AsyncIterable<ChatEvent>;
}

/** `agent` is null when no LLM key is configured. */
export function createChatService(agent: Agent | null): ChatService {
  return {
    async *stream(body, signal) {
      // Sent before calling the model so that the client gets feedback immediately.
      yield { type: "start" };
      if (!agent) {
        yield { type: "error", error: { code: "llm_not_configured", message: "服务端尚未配置模型密钥。" } };
        return;
      }

      const startedAt = Date.now();
      const steps: string[] = [];
      try {
        for await (const event of agent.run(body.messages, signal)) {
          if (event.type === "step") {
            steps.push(event.step.name);
            yield event;
            continue;
          }
          const { answer, usage } = event;
          const latencyMs = Date.now() - startedAt;
          // Metadata only: questions and answers may contain personal information.
          console.log("[chat] done", JSON.stringify({ kind: answer.kind, steps, ...usage, latencyMs }));
          yield { type: "answer", answer };
          yield {
            type: "done",
            usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, latencyMs },
          };
        }
      } catch (err) {
        // The client is gone, so nobody would read an error event.
        if (signal.aborted) return;
        logError(err, steps);
        yield { type: "error", error: toApiError(err) };
      }
    },
  };
}

function logError(err: unknown, steps: string[]): void {
  if (err instanceof LLMError) {
    console.error("[chat] llm error", JSON.stringify({ code: err.code, status: err.status, steps }));
  } else if (err instanceof AgentTimeoutError || err instanceof IndexNotReadyError) {
    console.error(`[chat] ${err.name}: ${err.message}`, JSON.stringify({ steps }));
  } else {
    console.error("[chat] unexpected error:", err);
  }
}

const LLM_UNAVAILABLE: ApiError = { code: "llm_unavailable", message: "模型服务暂时不可用，请稍后重试。" };
const LLM_INVALID_OUTPUT: ApiError = { code: "llm_unavailable", message: "模型没有返回有效的结果，请重试。" };
const TIMEOUT: ApiError = { code: "llm_timeout", message: "分析超时，请重试，或者把问题拆小一些。" };

/** Vendor details (balance, key problems, raw messages) stay in the server log. */
const PUBLIC_ERRORS: Partial<Record<LLMErrorCode, ApiError>> = {
  rate_limit: { code: "llm_busy", message: "当前请求较多，请稍后重试。" },
  timeout: TIMEOUT,
  network: LLM_UNAVAILABLE,
  provider: LLM_UNAVAILABLE,
  auth: LLM_UNAVAILABLE,
  insufficient_balance: LLM_UNAVAILABLE,
  context_length: { code: "context_too_long", message: "对话内容过长，请新建对话后重试。" },
  schema_violation: LLM_INVALID_OUTPUT,
  output_truncated: LLM_INVALID_OUTPUT,
};

function toApiError(err: unknown): ApiError {
  if (err instanceof AgentTimeoutError) return TIMEOUT;
  if (err instanceof IndexNotReadyError) {
    return { code: "search_unavailable", message: "法条检索尚未准备好，请联系管理员。" };
  }
  const known = err instanceof LLMError ? PUBLIC_ERRORS[err.code] : undefined;
  return known ?? { code: "internal_error", message: "服务内部错误，请稍后重试。" };
}
