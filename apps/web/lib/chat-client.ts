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

export class ChatRequestError extends Error {
  override name = "ChatRequestError";
  constructor(readonly error: ApiError) {
    super(error.message);
  }
}

/**
 * Calls the API. The visitor token goes in every request and the session cookie too (`credentials`); the
 * server uses the session when there is one.
 */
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

/** The connection ended before the answer did. The answer may still be running on the server. */
export class StreamInterruptedError extends Error {
  override name = "StreamInterruptedError";
}

export interface StreamedEvent {
  event: ChatEvent;
  /** From the SSE id `<run>:<seq>`: what is needed to reconnect. */
  runId?: string;
  seq?: number;
}

/** Three missed heartbeats. */
const IDLE_MS = 45_000;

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

/**
 * Streams one answer, paid for with `apiKey` if given. Throws if the request is rejected or the stream ends
 * without a final event.
 */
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

/** Goes on with an answer after the events up to `after`. */
export async function* resumeRun(runId: string, after: number, signal: AbortSignal): AsyncGenerator<StreamedEvent> {
  yield* readEvents(await request(`/runs/${encodeURIComponent(runId)}/events?after=${after}`, { signal }));
}

/** The answer still being written for a conversation, if any. */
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
 * Stops an answer on the server. Closing the connection is not enough any more: the server keeps answers
 * going so that a client can reconnect. `keepalive` lets the request finish even if the page is closing.
 */
export async function cancelRun(runId: string): Promise<void> {
  await request(`/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", keepalive: true }).catch(() => undefined);
}

export async function listConversations(signal: AbortSignal): Promise<ConversationList> {
  return ConversationListSchema.parse(await (await request("/conversations", { signal })).json());
}

export async function getConversation(id: string, signal: AbortSignal): Promise<Conversation> {
  return ConversationSchema.parse(await (await request(`/conversations/${encodeURIComponent(id)}`, { signal })).json());
}

/** Succeeds if the conversation is already gone, e.g. deleted in another tab. */
export async function deleteConversation(id: string): Promise<void> {
  try {
    await request(`/conversations/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (err) {
    if (!(err instanceof ChatRequestError && err.error.code === "not_found")) throw err;
  }
}
