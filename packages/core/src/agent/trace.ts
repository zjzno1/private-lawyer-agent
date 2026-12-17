import type { NodeName, NodeSpan, SpanDetail } from "@pla/shared";
import { LLMError, type ChatChunk, type ChatRequest, type ChatResult, type LLMProvider, type Usage } from "../llm/index";

/**
 * 收集一次 Agent 运行的 span：状态图的每个节点一个，包含其中的模型调用。由调用方创建，这样运行失败或被取消后，
 * 记录仍然拿得到。
 */
export class RunTrace {
  readonly spans: NodeSpan[] = [];
  private readonly origin: number;

  // 时钟可以替换，测试时用假时钟。performance.now() 单调递增，不受系统时间调整影响。
  constructor(private readonly now: () => number = () => performance.now()) {
    this.origin = now();
  }

  /** 从创建追踪对象到现在经过的毫秒数。 */
  elapsedMs(): number {
    return Math.round(this.now() - this.origin);
  }

  /** 开始记录一个节点。span 立即放进列表，所以节点中途失败也会留下记录。 */
  begin(name: NodeName): ActiveSpan {
    const span: NodeSpan = { name, startMs: this.elapsedMs(), durationMs: 0, error: null, detail: {}, calls: [] };
    this.spans.push(span);
    return new ActiveSpan(span, this);
  }
}

/** 正在进行的 span，节点结束时调用 end()。 */
export class ActiveSpan {
  constructor(
    private readonly span: NodeSpan,
    private readonly trace: RunTrace,
  ) {}

  /** 添加计数或标签。绝不能传入来自对话的文字。 */
  readonly note = (detail: SpanDetail): void => {
    Object.assign(this.span.detail, detail);
  };

  /** 结束计时；传入 error 时记录错误代码。 */
  end(error?: unknown): void {
    this.span.durationMs = this.trace.elapsedMs() - this.span.startMs;
    if (error !== undefined) this.span.error = errorCode(error);
  }

  /** 返回功能相同的模型客户端，但每次调用都会记录到这个 span（装饰器模式）。 */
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

  /** 流式调用的记录。流可能正常结束、出错或被中途放弃，用 once 保证只记录一次。 */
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
      // 调用方提前停止读取，请求随之取消。正常结束时 once 不会重复记录。
      once({ error: new LLMError("aborted", "Stream closed by the consumer") });
    }
  }

  /** 追加一条模型调用记录。失败的调用没有用量，token 记为 0，费用记为 null。 */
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

/** 一次调用的结果：成功时有 usage，失败时有 error。 */
interface CallOutcome {
  usage?: Usage;
  finishReason?: ChatResult["finishReason"];
  error?: unknown;
}

/** 错误的简短标签，不含具体内容。不记录错误消息，因为其中可能引用了用户输入。 */
export function errorCode(error: unknown): string {
  if (error instanceof LLMError) return error.code;
  if (error instanceof Error) return error.name;
  return "unknown";
}
