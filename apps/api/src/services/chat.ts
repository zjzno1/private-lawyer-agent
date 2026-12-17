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

/** 模型能看到的历史问答轮数。更早的会被去掉，让提示词保持简短。 */
const MAX_HISTORY_TURNS = 10;
/**
 * 模型能看到的历史字符数，约 8,000 个 token。每一轮最多 8,000 个字符，如果没有这个限制，访客只用一次提问的次数，
 * 就能让回答中的每次模型调用都读取 80,000 个字符。
 */
const MAX_HISTORY_CHARS = 12_000;

export interface ChatService {
  /** 从不抛出异常：失败以最后一个 `error` 事件的形式报告。`apiKey` 是提问者自带的密钥（如果有）。 */
  stream(owner: string, body: ChatBody, signal: AbortSignal, apiKey?: string): AsyncIterable<ChatEvent>;
}

/** 运行结束后的记录去向。记录不会拖慢或破坏回答。 */
export type RunLog = Pick<RunStore, "record">;

/**
 * 没有配置模型密钥时，`serverAgent` 为 null。`agentFor` 创建一个使用提问者自带密钥的 Agent；
 * 密钥只在这次回答期间存在，不能保存，也不能写进日志。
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
      // 第一步：保存问题（或取出要重新回答的问题）。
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
      // 在调用模型之前发送，让客户端立即得到反馈。
      yield { type: "start", conversationId: turn.conversationId };

      const stored = turn.turns.at(-1)!;
      if (stored.answer) {
        // 回答保存之后连接才断开。直接再发送一次，不必花钱重新生成。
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
      // 如果客户端在回答之前离开，就保持 "aborted"：此时这个生成器会从外部被关闭。
      let outcome: RunOutcome = "aborted";
      let failure: string | null = null;
      // 第二步：运行 Agent，把进度实时转发给客户端。
      try {
        // 每个问题一个 thread：重新回答时，从上次失败的地方继续。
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
          // 只记录元数据：问题和回答可能包含个人信息。
          console.log("[chat] done", JSON.stringify({ kind: answer.kind, steps: names(steps), ...usage, latencyMs }));
          // 先保存再发送，这样用户看到的回答在刷新之后仍然存在。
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
        // 客户端已经离开，没有人会读到错误事件。
        if (signal.aborted) return;
        outcome = "error";
        failure = failureCode(err);
        logError(err, steps);
        yield { type: "error", error: (ownKey && toOwnKeyError(err)) || toApiError(err) };
      } finally {
        // 不等待它完成：客户端不应该等待记录工作，这里的失败也不能影响客户端。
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

/** 尽量与错误事件的代码一致，但保留更具体的信息，例如 "insufficient_balance"。 */
function failureCode(err: unknown): string {
  if (err instanceof AgentTimeoutError) return "agent_timeout";
  if (err instanceof IndexNotReadyError) return "index_not_ready";
  return err instanceof LLMError ? err.code : errorCode(err);
}

/**
 * 模型看到的对话，最新的在最后。没有得到回答的问题也会保留，因为其中可能有事实。当前问题一定包含在内；
 * 更早的只在长度允许时包含。
 */
export function toHistory(turns: OpenTurn["turns"]): ChatTurn[] {
  const kept: ChatTurn[][] = [];
  let budget = MAX_HISTORY_CHARS;
  // 从最新的一轮往前累加，超出字符预算就停止。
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

/** 只取步骤名称：步骤中的检索语句来自用户的问题，不能写进日志。 */
const names = (steps: Step[]) => steps.map((s) => s.name);

/** 记录错误，不含对话内容。 */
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

/** 厂商的细节（余额、密钥问题、原始消息）只留在服务端日志中。 */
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

/** 只有密钥的主人才能解决的问题，要明确告诉他。 */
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

/** 把内部错误转换为给用户看的提示；未知错误统一显示为“服务内部错误”。 */
function toApiError(err: unknown): ApiError {
  if (err instanceof AgentTimeoutError) return TIMEOUT;
  if (err instanceof IndexNotReadyError) {
    return { code: "search_unavailable", message: "法条检索尚未准备好，请联系管理员。" };
  }
  const known = err instanceof LLMError ? PUBLIC_ERRORS[err.code] : undefined;
  return known ?? { code: "internal_error", message: "服务内部错误，请稍后重试。" };
}
