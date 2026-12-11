import {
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
import { readSseData } from "./sse";
import { visitorToken } from "./visitor";

export class ChatRequestError extends Error {
  override name = "ChatRequestError";
  constructor(readonly error: ApiError) {
    super(error.message);
  }
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${API_BASE_URL}/api/v1${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${visitorToken()}` },
  });
  if (res.ok) return res;
  const body = (await res.json().catch(() => undefined)) as { error?: unknown } | undefined;
  const parsed = ApiErrorSchema.safeParse(body?.error);
  throw new ChatRequestError(
    parsed.success ? parsed.data : { code: "internal_error", message: `请求失败（HTTP ${res.status}）` },
  );
}

/** Streams one answer. Throws if the request is rejected or the stream ends without a final event. */
export async function* streamChat(body: ChatBody, signal: AbortSignal): AsyncGenerator<ChatEvent> {
  const res = await request("/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.body) throw new Error("Response has no body");

  for await (const data of readSseData(res.body)) {
    const event = ChatEventSchema.parse(JSON.parse(data));
    yield event;
    if (event.type === "done" || event.type === "error") return;
  }
  throw new Error("Stream ended before completion");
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
