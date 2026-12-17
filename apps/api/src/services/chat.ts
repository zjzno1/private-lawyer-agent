import { AgentTimeoutError, errorCode, RunTrace, type Agent } from "@pla/core/agent";
import { LLMError, type LLMErrorCode } from "@pla/core/llm";
import { IndexNotReadyError } from "@pla/core/retrieval";
import type { ConversationStore, OpenTurn, RunStore } from "@pla/db";
import {
  answerToText,
  traceTotals,
  type ApiError,
  type ChatBody,
  type ChatEvent,
  type ChatTurn,
  type RunOutcome,
  type Step,
} from "@pla/shared";
import { describeError } from "./log";

/** Questions, with their answers, that the model sees. Older ones are dropped to keep prompts short. */
const MAX_HISTORY_TURNS = 10;
/**
 * Characters of earlier turns the model sees, about 8,000 tokens. Every turn may hold 8,000 characters, so
 * without this a visitor could make each of the several model calls of an answer read 80,000 characters
 * for the price of one counted question.
 */
const MAX_HISTORY_CHARS = 12_000;

export interface ChatService {
  /** Never throws: failures are reported as a final `error` event. `apiKey` is the asker's own key, if any. */
  stream(owner: string, body: ChatBody, signal: AbortSignal, apiKey?: string): AsyncIterable<ChatEvent>;
}

/** Where finished runs go. Recording never delays or breaks an answer. */
export type RunLog = Pick<RunStore, "record">;

/**
 * `serverAgent` is null when no LLM key is configured. `agentFor` makes an agent that uses the asker's key; the
 * key lives only as long as the answer takes and must never be stored or logged.
 */
export function createChatService(
  serverAgent: Agent | null,
  store: ConversationStore,
  runs?: RunLog,
  agentFor?: (apiKey: string) => Agent,
): ChatService {
  return {
    async *stream(owner, body, signal, apiKey) {
      const ownKey = apiKey !== undefined && agentFor !== undefined;
      let turn: OpenTurn | undefined;
      try {
        turn =
          "retry" in body
            ? await store.reopen(owner, body.conversationId)
            : await store.ask(owner, body.content, body.conversationId);
      } catch (err) {
        logError(err, []);
        yield { type: "error", error: toApiError(err) };
        return;
      }
      if (!turn) {
        yield { type: "error", error: { code: "not_found", message: "这个对话不存在或已被删除。" } };
        return;
      }
      // Sent before calling the model so that the client gets feedback immediately.
      yield { type: "start", conversationId: turn.conversationId };

      const stored = turn.turns.at(-1)!;
      if (stored.answer) {
        // The connection broke after the answer was stored. Send it again instead of paying for a new one.
        for (const step of stored.steps) yield { type: "step", step };
        yield { type: "answer", answer: stored.answer };
        yield { type: "done" };
        return;
      }
      const agent = ownKey ? agentFor(apiKey) : serverAgent;
      if (!agent) {
        yield { type: "error", error: { code: "llm_not_configured", message: "请先填写你自己的 API key，再重新回答。" } };
        return;
      }

      const trace = new RunTrace();
      const steps: Step[] = [];
      // Stays "aborted" if the client leaves before the answer: this generator is then closed from outside.
      let outcome: RunOutcome = "aborted";
      let failure: string | null = null;
      try {
        // One thread per question: answering it again goes on from where the failed attempt stopped.
        const threadId = `${turn.conversationId}:${turn.position}`;
        for await (const event of agent.run(toHistory(turn.turns), { signal, trace, threadId })) {
          if (event.type === "step") {
            steps.push(event.step);
            yield event;
            continue;
          }
          const { answer, usage } = event;
          outcome = answer.kind;
          const latencyMs = trace.elapsedMs();
          // Metadata only: questions and answers may contain personal information.
          console.log("[chat] done", JSON.stringify({ kind: answer.kind, steps: names(steps), ...usage, latencyMs }));
          // Stored first, so that an answer the user has seen is also there after a reload.
          const saved = await store.saveAnswer(turn, answer, steps).catch((err: unknown) => {
            logError(err, steps);
            return false;
          });
          yield { type: "answer", answer };
          if (!saved) {
            yield { type: "error", error: NOT_SAVED };
            return;
          }
          yield {
            type: "done",
            usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, latencyMs },
          };
        }
      } catch (err) {
        // The client is gone, so nobody would read an error event.
        if (signal.aborted) return;
        outcome = "error";
        failure = failureCode(err);
        logError(err, steps);
        yield { type: "error", error: (ownKey && toOwnKeyError(err)) || toApiError(err) };
      } finally {
        // Not awaited: the client should not wait for bookkeeping, and a failure here must not reach it.
        void runs
          ?.record({
            conversationId: turn.conversationId,
            agentVersion: agent.version,
            outcome,
            errorCode: failure,
            latencyMs: trace.elapsedMs(),
            ...traceTotals(trace.spans),
            spans: trace.spans,
          })
          .catch((err: unknown) => console.error("[chat] run not recorded:", describeError(err)));
      }
    },
  };
}

/** Matches the codes of the error event where there is one, e.g. "insufficient_balance" stays specific. */
function failureCode(err: unknown): string {
  if (err instanceof AgentTimeoutError) return "agent_timeout";
  if (err instanceof IndexNotReadyError) return "index_not_ready";
  return err instanceof LLMError ? err.code : errorCode(err);
}

/**
 * The conversation as the model sees it, newest last. Questions that were never answered stay, as they may
 * hold facts. The current question is always included; earlier turns only while they fit the budget.
 */
export function toHistory(turns: OpenTurn["turns"]): ChatTurn[] {
  const kept: ChatTurn[][] = [];
  let budget = MAX_HISTORY_CHARS;
  for (const [i, { question, answer }] of turns.slice(-MAX_HISTORY_TURNS).reverse().entries()) {
    const turn: ChatTurn[] = [
      { role: "user", content: question },
      ...(answer ? [{ role: "assistant" as const, content: answerToText(answer), kind: answer.kind }] : []),
    ];
    const size = turn.reduce((n, t) => n + t.content.length, 0);
    if (i > 0 && size > budget) break;
    budget -= size;
    kept.unshift(turn);
  }
  return kept.flat();
}

/** Step names only: the search queries of a step are derived from the user's question. */
const names = (steps: Step[]) => steps.map((s) => s.name);

function logError(err: unknown, done: Step[]): void {
  const steps = names(done);
  if (err instanceof LLMError) {
    console.error("[chat] llm error", JSON.stringify({ code: err.code, status: err.status, steps }));
  } else if (err instanceof AgentTimeoutError || err instanceof IndexNotReadyError) {
    console.error(`[chat] ${err.name}: ${err.message}`, JSON.stringify({ steps }));
  } else {
    console.error("[chat] unexpected error:", describeError(err));
  }
}

const NOT_SAVED: ApiError = {
  code: "internal_error",
  message: "回答没有保存成功，刷新页面后会丢失。需要的话请先复制。",
};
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

/** Problems only the owner of the key can solve, so they are told. */
function toOwnKeyError(err: unknown): ApiError | undefined {
  if (!(err instanceof LLMError)) return undefined;
  if (err.code === "auth") {
    return { code: "api_key_invalid", message: "你填写的 API key 无效或已停用，请检查后重新填写。" };
  }
  if (err.code === "insufficient_balance") {
    return { code: "api_key_no_balance", message: "你的 API key 所属账户余额不足，请充值后重新回答。" };
  }
  return undefined;
}

function toApiError(err: unknown): ApiError {
  if (err instanceof AgentTimeoutError) return TIMEOUT;
  if (err instanceof IndexNotReadyError) {
    return { code: "search_unavailable", message: "法条检索尚未准备好，请联系管理员。" };
  }
  const known = err instanceof LLMError ? PUBLIC_ERRORS[err.code] : undefined;
  return known ?? { code: "internal_error", message: "服务内部错误，请稍后重试。" };
}
