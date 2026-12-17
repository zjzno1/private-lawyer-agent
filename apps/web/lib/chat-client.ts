import {
  ActiveRunSchema,
  API_KEY_HEADER,
  ApiErrorSchema,
  ChatEventSchema,
  ConversationListSchema,
  ConversationSchema,
  type ApiError,
  type ChatBody,
  type ChatEvent,
  type Conversation,
  type ConversationList,
} from "@pla/shared";
import { API_BASE_URL } from "./config";
import { readSse } from "./sse";
import { visitorToken } from "./visitor";

/** 服务端明确拒绝了请求，带有错误代码和提示。 */
export class ChatRequestError extends Error {
  override name = "ChatRequestError";
  constructor(readonly error: ApiError) {
    super(error.message);
  }
}

/** 调用 API。每个请求都带上访客令牌和会话 cookie（`credentials`）；有会话时，服务端优先使用会话。 */
export async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${API_BASE_URL}/api/v1${path}`, {
    ...init,
    credentials: "include",
    headers: { ...init.headers, Authorization: `Bearer ${visitorToken()}` },
  });
  if (res.ok) return res;
  const body = (await res.json().catch(() => undefined)) as { error?: unknown } | undefined;
  const parsed = ApiErrorSchema.safeParse(body?.error);
  throw new ChatRequestError(
    parsed.success ? parsed.data : { code: "internal_error", message: `请求失败（HTTP ${res.status}）` },
  );
}

/** 连接在回答结束之前断开了。回答可能仍在服务端继续。 */
export class StreamInterruptedError extends Error {
  override name = "StreamInterruptedError";
}

export interface StreamedEvent {
  event: ChatEvent;
  /** 来自 SSE 的 id `<run>:<seq>`，重新连接时需要。 */
  runId?: string;
  seq?: number;
}

/** 相当于连续三次没有收到心跳。 */
const IDLE_MS = 45_000;

/** 把响应体解析为事件，并校验格式。收到 done 或 error 才算正常结束。 */
async function* readEvents(res: Response): AsyncGenerator<StreamedEvent> {
  if (!res.body) throw new StreamInterruptedError("Response has no body");
  for await (const { id, data } of readSse(res.body, { idleMs: IDLE_MS })) {
    const event = ChatEventSchema.parse(JSON.parse(data));
    const [runId, seq] = id?.split(":") ?? [];
    yield { event, ...(runId && seq ? { runId, seq: Number(seq) } : {}) };
    if (event.type === "done" || event.type === "error") return;
  }
  throw new StreamInterruptedError("Stream ended before completion");
}

/** 以流的方式获取一个回答，传了 `apiKey` 就用它付费。请求被拒绝，或者流没有最终事件就结束时，会抛出异常。 */
export async function* streamChat(body: ChatBody, signal: AbortSignal, apiKey?: string): AsyncGenerator<StreamedEvent> {
  yield* readEvents(
    await request("/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(apiKey ? { [API_KEY_HEADER]: apiKey } : {}) },
      body: JSON.stringify(body),
      signal,
    }),
  );
}

/** 从编号 `after` 之后的事件开始，继续接收回答。 */
export async function* resumeRun(runId: string, after: number, signal: AbortSignal): AsyncGenerator<StreamedEvent> {
  yield* readEvents(await request(`/runs/${encodeURIComponent(runId)}/events?after=${after}`, { signal }));
}

/** 某个对话仍在生成的回答，没有则返回 undefined。 */
export async function findActiveRun(conversationId: string, signal: AbortSignal): Promise<string | undefined> {
  try {
    const res = await request(`/runs?conversationId=${encodeURIComponent(conversationId)}`, { signal });
    return ActiveRunSchema.parse(await res.json()).runId;
  } catch (err) {
    if (err instanceof ChatRequestError && err.error.code === "not_found") return undefined;
    throw err;
  }
}

/**
 * 在服务端停止生成回答。只关闭连接已经不够了：服务端会让回答继续，以便客户端重新连接。`keepalive`
 * 让请求在页面关闭时也能发送完。
 */
export async function cancelRun(runId: string): Promise<void> {
  await request(`/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", keepalive: true }).catch(() => undefined);
}

/** 读取历史对话列表。 */
export async function listConversations(signal: AbortSignal): Promise<ConversationList> {
  return ConversationListSchema.parse(await (await request("/conversations", { signal })).json());
}

/** 读取一个对话的全部内容。 */
export async function getConversation(id: string, signal: AbortSignal): Promise<Conversation> {
  return ConversationSchema.parse(await (await request(`/conversations/${encodeURIComponent(id)}`, { signal })).json());
}

/** 对话已经不存在（例如在另一个标签页中删除了）时也算成功。 */
export async function deleteConversation(id: string): Promise<void> {
  try {
    await request(`/conversations/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (err) {
    if (!(err instanceof ChatRequestError && err.error.code === "not_found")) throw err;
  }
}
