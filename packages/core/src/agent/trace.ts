import type { NodeName, NodeSpan, SpanDetail } from "@pla/shared";
import { LLMError, type ChatChunk, type ChatRequest, type ChatResult, type LLMProvider, type Usage } from "../llm/index";

/**
 * Collects the spans of one agent run: one per graph node, each with the model calls made in it.
 * The caller creates it, so that the spans of a failed or cancelled run are still there afterwards.
 */
export class RunTrace {
  readonly spans: NodeSpan[] = [];
  private readonly origin: number;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.origin = now();
  }

  /** Milliseconds since the trace was created. */
  elapsedMs(): number {
    return Math.round(this.now() - this.origin);
  }

  begin(name: NodeName): ActiveSpan {
    const span: NodeSpan = { name, startMs: this.elapsedMs(), durationMs: 0, error: null, detail: {}, calls: [] };
    this.spans.push(span);
    return new ActiveSpan(span, this);
  }
}

export class ActiveSpan {
  constructor(
    private readonly span: NodeSpan,
    private readonly trace: RunTrace,
  ) {}

  /** Adds counts or labels. Never pass text taken from the conversation. */
  readonly note = (detail: SpanDetail): void => {
    Object.assign(this.span.detail, detail);
  };

  end(error?: unknown): void {
    this.span.durationMs = this.trace.elapsedMs() - this.span.startMs;
    if (error !== undefined) this.span.error = errorCode(error);
  }

  /** The same provider, with every call recorded in this span. */
  llm(provider: LLMProvider): LLMProvider {
    return {
      chat: async (req) => {
        const startMs = this.trace.elapsedMs();
        try {
          const res = await provider.chat(req);
          this.record(req, startMs, { usage: res.usage, finishReason: res.finishReason });
          return res;
        } catch (error) {
          this.record(req, startMs, { error });
          throw error;
        }
      },
      stream: (req) => this.recordStream(provider, req),
    };
  }

  private async *recordStream(provider: LLMProvider, req: ChatRequest): AsyncGenerator<ChatChunk> {
    const startMs = this.trace.elapsedMs();
    let recorded = false;
    const once = (outcome: CallOutcome) => {
      if (recorded) return;
      recorded = true;
      this.record(req, startMs, outcome);
    };
    try {
      for await (const chunk of provider.stream(req)) {
        if (chunk.type === "done") once({ usage: chunk.usage, finishReason: chunk.finishReason });
        yield chunk;
      }
    } catch (error) {
      once({ error });
      throw error;
    } finally {
      // The consumer stopped reading early, which cancels the request.
      once({ error: new LLMError("aborted", "Stream closed by the consumer") });
    }
  }

  private record(req: ChatRequest, startMs: number, { usage, finishReason, error }: CallOutcome): void {
    this.span.calls.push({
      tier: req.tier ?? "main",
      thinking: req.thinking ?? "off",
      model: usage?.model ?? null,
      startMs,
      durationMs: this.trace.elapsedMs() - startMs,
      inputTokens: usage?.inputTokens ?? 0,
      cachedInputTokens: usage?.cachedInputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      reasoningTokens: usage?.reasoningTokens ?? 0,
      costUsd: usage ? usage.estimatedCostUsd : null,
      attempts: usage?.attempts ?? 1,
      finishReason: finishReason ?? null,
      error: error === undefined ? null : errorCode(error),
    });
  }
}

interface CallOutcome {
  usage?: Usage;
  finishReason?: ChatResult["finishReason"];
  error?: unknown;
}

/** A short, content-free label for an error. Messages are left out, as they may quote the input. */
export function errorCode(error: unknown): string {
  if (error instanceof LLMError) return error.code;
  if (error instanceof Error) return error.name;
  return "unknown";
}
