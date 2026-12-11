import { ApiErrorSchema, CHAT_LIMITS, ChatEventSchema, type ApiError, type ChatEvent, type ChatTurn } from "@pla/shared";
import { API_BASE_URL } from "./config";
import { readSseData } from "./sse";

/** Older turns are dropped to keep prompts short. Must not exceed CHAT_LIMITS.maxMessages. */
const MAX_HISTORY = Math.min(20, CHAT_LIMITS.maxMessages);

export class ChatRequestError extends Error {
  override name = "ChatRequestError";
  constructor(readonly error: ApiError) {
    super(error.message);
  }
}

/** Turns to send: empty ones (failed answers) are skipped and the window always starts with a user turn. */
export function toHistory(turns: ChatTurn[]): ChatTurn[] {
  const recent = turns.filter((t) => t.content.trim() !== "").slice(-MAX_HISTORY);
  const firstUser = recent.findIndex((t) => t.role === "user");
  return firstUser < 0 ? [] : recent.slice(firstUser);
}

/** Streams one answer. Throws if the request is rejected or the stream ends without a final event. */
export async function* streamChat(messages: ChatTurn[], signal: AbortSignal): AsyncGenerator<ChatEvent> {
  const res = await fetch(`${API_BASE_URL}/api/v1/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages }),
    signal,
  });

  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => undefined)) as { error?: unknown } | undefined;
    const parsed = ApiErrorSchema.safeParse(body?.error);
    throw new ChatRequestError(
      parsed.success ? parsed.data : { code: "internal_error", message: `请求失败（HTTP ${res.status}）` },
    );
  }

  for await (const data of readSseData(res.body)) {
    const event = ChatEventSchema.parse(JSON.parse(data));
    yield event;
    if (event.type === "done" || event.type === "error") return;
  }
  throw new Error("Stream ended before completion");
}
