import { LLMError } from "./errors";
import type { ChatChunk, ChatRequest, ChatResult, FinishReason, LLMProvider, Usage } from "./types";

export interface FakeReply {
  text: string;
  finishReason?: FinishReason;
  /** Emit a "thinking" chunk first when streaming. */
  thinking?: boolean;
  /** Fail after `text` has been streamed. */
  failAfter?: Error;
}

/** Scripted provider for tests: replies come from a queue and every request is recorded. */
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
    for (const char of reply.text) {
      if (req.signal?.aborted) throw new LLMError("aborted", "LLM request aborted");
      yield { type: "text", text: char };
    }
    if (reply.failAfter) throw reply.failAfter;
    yield { type: "done", finishReason: reply.finishReason ?? "stop", usage: fakeUsage(reply.text) };
  }

  private next(req: ChatRequest): FakeReply {
    this.requests.push(structuredClone({ ...req, signal: undefined }));
    const reply = this.queue.shift();
    if (!reply) throw new Error("FakeProvider: no scripted reply left");
    if (reply instanceof Error) throw reply;
    return reply;
  }
}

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
