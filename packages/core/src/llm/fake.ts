import { LLMError } from "./errors";
import type { ChatChunk, ChatRequest, ChatResult, FinishReason, LLMProvider, Usage } from "./types";

/** 一条预设回复。 */
export interface FakeReply {
  text: string;
  finishReason?: FinishReason;
  /** 流式输出时，先发送一个 "thinking" 片段。 */
  thinking?: boolean;
  /** 输出完 `text` 之后再失败，用来模拟中途断线。 */
  failAfter?: Error;
}

/** 测试用的模型：按队列顺序返回预设回复，并记录每次请求。 */
export class FakeProvider implements LLMProvider {
  readonly requests: ChatRequest[] = [];
  private readonly queue: (FakeReply | Error)[];

  constructor(replies: (FakeReply | Error | string)[]) {
    this.queue = replies.map((r) => (typeof r === "string" ? { text: r } : r));
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const reply = this.next(req);
    return { text: reply.text, finishReason: reply.finishReason ?? "stop", usage: fakeUsage(reply.text) };
  }

  async *stream(req: ChatRequest): AsyncGenerator<ChatChunk> {
    const reply = this.next(req);
    if (reply.thinking) yield { type: "thinking" };
    // 逐字输出，模拟真实的流式响应。
    for (const char of reply.text) {
      if (req.signal?.aborted) throw new LLMError("aborted", "LLM request aborted");
      yield { type: "text", text: char };
    }
    if (reply.failAfter) throw reply.failAfter;
    yield { type: "done", finishReason: reply.finishReason ?? "stop", usage: fakeUsage(reply.text) };
  }

  /** 记录请求并取出下一条回复。signal 无法克隆，所以去掉。 */
  private next(req: ChatRequest): FakeReply {
    this.requests.push(structuredClone({ ...req, signal: undefined }));
    const reply = this.queue.shift();
    if (!reply) throw new Error("FakeProvider: no scripted reply left");
    if (reply instanceof Error) throw reply;
    return reply;
  }
}

/** 固定的假用量，输出 token 数等于文字长度。 */
function fakeUsage(text: string): Usage {
  return {
    model: "fake",
    inputTokens: 10,
    cachedInputTokens: 0,
    outputTokens: text.length,
    reasoningTokens: 0,
    estimatedCostUsd: 0,
    latencyMs: 1,
    attempts: 1,
  };
}
