import OpenAI from "openai";
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionCreateParamsNonStreaming,
} from "openai/resources/chat/completions";
import { LLMError, toLLMError } from "./errors";
import { estimateCostUsd } from "./pricing";
import { waitBeforeRetry } from "./retry";
import type { ChatChunk, ChatRequest, ChatResult, FinishReason, LLMProvider, ModelTier, Usage } from "./types";

/** "deepseek" 会启用 DeepSeek 的额外请求参数；其他厂商可能拒绝这些参数。 */
export type LLMVendor = "deepseek" | "openai-compatible";

export interface OpenAICompatibleOptions {
  vendor: LLMVendor;
  baseURL: string;
  apiKey: string;
  models: Record<ModelTier, string>;
  /** 非流式：整次请求的时间上限。流式：两个片段之间允许的最长间隔。 */
  timeoutMs: number;
  maxRetries: number;
  /** 供测试替换网络请求。 */
  fetch?: typeof globalThis.fetch;
}

// DeepSeek 专有的参数，SDK 的类型里没有，所以自己定义。
type VendorParams = { thinking?: { type: "enabled" | "disabled" }; reasoning_effort?: "low" | "high" | "max" };
type RequestBody = Omit<ChatCompletionCreateParamsNonStreaming, "stream" | "reasoning_effort"> & VendorParams;

type RawUsage = NonNullable<ChatCompletion["usage"]>;

/**
 * 在调用方取消或超时时中断请求，并记住是哪一种原因。对于流式请求，SDK 自带的超时在收到响应头后就不再计时。而
 * DeepSeek 会很早发送响应头，排队期间再不断发送保活注释，所以 SDK 的超时永远不会触发。
 */
class AttemptGuard {
  private readonly controller = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private timedOut = false;

  constructor(
    private readonly timeoutMs: number,
    private readonly callerSignal: AbortSignal | undefined,
  ) {
    if (callerSignal?.aborted) this.controller.abort();
    else callerSignal?.addEventListener("abort", this.onCallerAbort, { once: true });
    this.touch();
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** 重新开始倒计时。流式请求每收到一个片段就调用一次。 */
  touch(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timedOut = true;
      this.controller.abort();
    }, this.timeoutMs);
  }

  /** 如果是这里中断了请求，返回对应的原因。 */
  cancellation(cause?: unknown): LLMError | undefined {
    if (this.callerSignal?.aborted) return new LLMError("aborted", "LLM request aborted", { cause });
    if (this.timedOut) return new LLMError("timeout", `No LLM response within ${this.timeoutMs} ms`, { cause });
    return undefined;
  }

  /** 清理定时器和监听器，每次尝试结束后都要调用，否则会泄漏。 */
  dispose(): void {
    clearTimeout(this.timer);
    this.callerSignal?.removeEventListener("abort", this.onCallerAbort);
  }

  private readonly onCallerAbort = (): void => this.controller.abort();
// 用箭头函数属性而不是方法：this 固定，并且 removeEventListener 能拿到同一个引用。
}

/** 把厂商的结束原因转换为统一的类型；意外的原因当作错误处理。 */
function mapFinishReason(reason: string): FinishReason {
  if (reason === "stop" || reason === "length" || reason === "content_filter") return reason;
  // DeepSeek 因负载过高而中断生成时，会报告 "insufficient_system_resource"。
  throw new LLMError("provider", `LLM stopped unexpectedly (${reason})`);
}

/** 适用于所有兼容 OpenAI 接口的模型服务，负责超时、重试、流式读取和用量统计。 */
export class OpenAICompatibleProvider implements LLMProvider {
  private readonly client: OpenAI;

  constructor(private readonly options: OpenAICompatibleOptions) {
    this.client = new OpenAI({
      baseURL: options.baseURL,
      apiKey: options.apiKey,
      // 重试由这里处理，这样才能统计尝试次数，并保证流不会重放。
      maxRetries: 0,
      timeout: options.timeoutMs,
      // SDK 在解析出错时会把原始内容写进日志，其中可能有用户输入，所以关闭。
      logLevel: "off",
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  /** 非流式请求：等待完整回复。可重试的错误会自动重试。 */
  async chat(req: ChatRequest): Promise<ChatResult> {
    const body = this.buildBody(req);
    const startedAt = Date.now();

    const timeoutMs = req.timeoutMs ?? this.options.timeoutMs;

    // 没有循环条件：成功时 return，不能再重试时由 waitBeforeRetry 抛出错误。
    for (let attempt = 0; ; attempt++) {
      const guard = new AttemptGuard(timeoutMs, req.signal);
      try {
        const res = await this.client.chat.completions.create(
          { ...body, stream: false } as ChatCompletionCreateParamsNonStreaming,
          { signal: guard.signal, timeout: timeoutMs },
        );
        const choice = res.choices[0];
        if (!choice) throw new LLMError("provider", "LLM returned no choices");
        return {
          text: choice.message.content ?? "",
          finishReason: mapFinishReason(choice.finish_reason),
          // 优先判断是否由 guard 中断，否则 SDK 只会报告笼统的“已取消”。
          usage: this.buildUsage(body.model, res.usage, startedAt, attempt + 1),
        };
      } catch (err) {
        const error = guard.cancellation(err) ?? toLLMError(err);
        await waitBeforeRetry(error, attempt, this.options.maxRetries, req.signal);
      } finally {
        guard.dispose();
      }
    }
  }

  /** 流式请求：逐段产生内容。只有在还没输出任何内容时才会重试。 */
  async *stream(req: ChatRequest): AsyncGenerator<ChatChunk> {
    const body = this.buildBody(req);
    const startedAt = Date.now();

    const timeoutMs = req.timeoutMs ?? this.options.timeoutMs;

    for (let attempt = 0; ; attempt++) {
      const guard = new AttemptGuard(timeoutMs, req.signal);
      let emitted = false;
      try {
        for await (const chunk of this.streamOnce(body, guard, timeoutMs, startedAt, attempt + 1)) {
          emitted = true;
          yield chunk;
        }
        return;
      } catch (err) {
        const error = guard.cancellation(err) ?? toLLMError(err);
        // 调用方一旦展示了部分内容，重试就会产生第二份不同的回答，所以直接报错。
        if (emitted) throw error;
        await waitBeforeRetry(error, attempt, this.options.maxRetries, req.signal);
      } finally {
        guard.dispose();
      }
    }
  /** 执行一次流式请求，把厂商的事件转换为统一的 ChatChunk。 */
  }

  private async *streamOnce(
    body: RequestBody,
    guard: AttemptGuard,
    timeoutMs: number,
    startedAt: number,
    attempts: number,
  ): AsyncGenerator<ChatChunk> {
    const events = (await this.client.chat.completions.create(
      { ...body, stream: true, stream_options: { include_usage: true } } as never,
      { signal: guard.signal, timeout: timeoutMs },
    )) as unknown as AsyncIterable<ChatCompletionChunk>;

    let thinkingReported = false;
    let finish: string | undefined;
    let usage: RawUsage | undefined;

    for await (const event of events) {
      guard.touch();
      // 开启 include_usage 后，最后一个事件的 `choices` 是空数组，只携带用量。
      if (event.usage) usage = event.usage;
      const choice = event.choices[0];
      if (!choice) continue;

      // 思考过程的文字不外传，只通知一次“正在思考”。
      const delta = choice.delta as { content?: string | null; reasoning_content?: string | null };
      if (delta.reasoning_content && !thinkingReported) {
        thinkingReported = true;
        yield { type: "thinking" };
      }
      if (delta.content) yield { type: "text", text: delta.content };
      if (choice.finish_reason) finish = choice.finish_reason;
    }

    // 请求被取消时，SDK 会静默结束循环；连接断开有时也像正常结束。没有下面的检查，半截回答就会被当成完整的。
    const cancelled = guard.cancellation();
    if (cancelled) throw cancelled;
    if (!finish) throw new LLMError("network", "LLM stream ended before completion");

    yield {
      type: "done",
      finishReason: mapFinishReason(finish),
      usage: this.buildUsage(body.model, usage, startedAt, attempts),
    };
  }

  /** 把统一的请求格式转换为接口参数；没有指定的选项不发送。 */
  private buildBody(req: ChatRequest): RequestBody {
    return {
      model: this.options.models[req.tier ?? "main"],
      messages: req.messages,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.maxTokens !== undefined ? { max_tokens: req.maxTokens } : {}),
      ...(req.json ? { response_format: { type: "json_object" as const } } : {}),
      ...this.vendorParams(req),
    };
  }

  /** 厂商专有参数。非 DeepSeek 时返回空对象。 */
  private vendorParams(req: ChatRequest): VendorParams {
    if (this.options.vendor !== "deepseek") return {};
    // DeepSeek 默认开启思考，所以 "off" 必须明确发送。
    const thinking = req.thinking ?? "off";
    if (thinking === "off") return { thinking: { type: "disabled" } };
    return { thinking: { type: "enabled" }, reasoning_effort: thinking };
  }

  /** 汇总用量。latencyMs 从第一次尝试开始计算，包含重试的等待时间。 */
  private buildUsage(model: string, raw: RawUsage | undefined, startedAt: number, attempts: number): Usage {
    const tokens = {
      inputTokens: raw?.prompt_tokens ?? 0,
      cachedInputTokens: raw?.prompt_tokens_details?.cached_tokens ?? 0,
      outputTokens: raw?.completion_tokens ?? 0,
    };
    return {
      model,
      ...tokens,
      reasoningTokens: raw?.completion_tokens_details?.reasoning_tokens ?? 0,
      estimatedCostUsd: raw ? estimateCostUsd(model, tokens, new Date(startedAt)) : null,
      latencyMs: Date.now() - startedAt,
      attempts,
    };
  }
}
