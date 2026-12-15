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

/** "deepseek" enables DeepSeek's extra request parameters; other vendors may reject them. */
export type LLMVendor = "deepseek" | "openai-compatible";

export interface OpenAICompatibleOptions {
  vendor: LLMVendor;
  baseURL: string;
  apiKey: string;
  models: Record<ModelTier, string>;
  /** Non-streaming: limit for one whole attempt. Streaming: longest allowed gap between chunks. */
  timeoutMs: number;
  maxRetries: number;
  /** Test seam. */
  fetch?: typeof globalThis.fetch;
}

type VendorParams = { thinking?: { type: "enabled" | "disabled" }; reasoning_effort?: "low" | "high" | "max" };
type RequestBody = Omit<ChatCompletionCreateParamsNonStreaming, "stream" | "reasoning_effort"> & VendorParams;

type RawUsage = NonNullable<ChatCompletion["usage"]>;

/**
 * Cancels an attempt on caller abort or timeout, and remembers which of the two happened.
 * For streams the SDK's own timeout stops counting once the response headers arrive. DeepSeek sends
 * headers early and then keep-alive comments while a request is queued, so it would never fire.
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

  /** Restarts the countdown. */
  touch(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timedOut = true;
      this.controller.abort();
    }, this.timeoutMs);
  }

  /** The reason this guard cancelled the attempt, if it did. */
  cancellation(cause?: unknown): LLMError | undefined {
    if (this.callerSignal?.aborted) return new LLMError("aborted", "LLM request aborted", { cause });
    if (this.timedOut) return new LLMError("timeout", `No LLM response within ${this.timeoutMs} ms`, { cause });
    return undefined;
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.callerSignal?.removeEventListener("abort", this.onCallerAbort);
  }

  private readonly onCallerAbort = (): void => this.controller.abort();
}

function mapFinishReason(reason: string): FinishReason {
  if (reason === "stop" || reason === "length" || reason === "content_filter") return reason;
  // DeepSeek reports "insufficient_system_resource" when it interrupts a generation under load.
  throw new LLMError("provider", `LLM stopped unexpectedly (${reason})`);
}

export class OpenAICompatibleProvider implements LLMProvider {
  private readonly client: OpenAI;

  constructor(private readonly options: OpenAICompatibleOptions) {
    this.client = new OpenAI({
      baseURL: options.baseURL,
      apiKey: options.apiKey,
      // Retries are handled here so that attempts are counted and streams are never replayed.
      maxRetries: 0,
      timeout: options.timeoutMs,
      // The SDK logs raw payloads on parse errors; those may contain user input.
      logLevel: "off",
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const body = this.buildBody(req);
    const startedAt = Date.now();

    const timeoutMs = req.timeoutMs ?? this.options.timeoutMs;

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
        // Once the caller has shown some output, a retry would produce a second, different answer.
        if (emitted) throw error;
        await waitBeforeRetry(error, attempt, this.options.maxRetries, req.signal);
      } finally {
        guard.dispose();
      }
    }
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
      // With include_usage the final event has an empty `choices` array and only carries usage.
      if (event.usage) usage = event.usage;
      const choice = event.choices[0];
      if (!choice) continue;

      const delta = choice.delta as { content?: string | null; reasoning_content?: string | null };
      if (delta.reasoning_content && !thinkingReported) {
        thinkingReported = true;
        yield { type: "thinking" };
      }
      if (delta.content) yield { type: "text", text: delta.content };
      if (choice.finish_reason) finish = choice.finish_reason;
    }

    // The SDK ends the loop silently when the request is aborted, and a dropped connection can also
    // look like a normal end. Without these checks a half answer would pass as a complete one.
    const cancelled = guard.cancellation();
    if (cancelled) throw cancelled;
    if (!finish) throw new LLMError("network", "LLM stream ended before completion");

    yield {
      type: "done",
      finishReason: mapFinishReason(finish),
      usage: this.buildUsage(body.model, usage, startedAt, attempts),
    };
  }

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

  private vendorParams(req: ChatRequest): VendorParams {
    if (this.options.vendor !== "deepseek") return {};
    // DeepSeek reasons by default, so "off" has to be sent explicitly.
    const thinking = req.thinking ?? "off";
    if (thinking === "off") return { thinking: { type: "disabled" } };
    return { thinking: { type: "enabled" }, reasoning_effort: thinking };
  }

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
