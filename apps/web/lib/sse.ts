export interface SseMessage {
  /** The event's `id` field, if it had one. */
  id?: string;
  data: string;
}

export class StreamStalledError extends Error {
  override name = "StreamStalledError";
}

/**
 * Yields the server-sent events in a byte stream.
 *
 * `EventSource` only supports GET, so POST streams are read with fetch and parsed here. Network chunks
 * do not line up with events: one chunk may hold several events, half an event, or half a character.
 *
 * `idleMs`: the server sends a heartbeat every 15 s. A connection that stays silent much longer has died
 * without closing, which happens when a phone sleeps or the network changes; waiting would hang forever.
 */
export async function* readSse(body: ReadableStream<Uint8Array>, { idleMs }: { idleMs?: number } = {}): AsyncGenerator<SseMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await (idleMs ? withTimeout(reader.read(), idleMs) : reader.read());
      // `stream: true` keeps an incomplete multi-byte character for the next chunk.
      buffer += decoder.decode(value, { stream: !done });
      // A chunk may end between "\r" and "\n"; hold the "\r" back until the next chunk arrives.
      const held = !done && buffer.endsWith("\r") ? "\r" : "";
      buffer = buffer.slice(0, buffer.length - held.length).replace(/\r\n?/g, "\n");

      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const message = parseEvent(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (message) yield message;
      }
      buffer += held;
      // An event without its closing blank line is incomplete and is dropped, as the spec requires.
      if (done) return;
    }
  } finally {
    // Reached on early exit too; cancelling closes the connection.
    await reader.cancel().catch(() => undefined);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StreamStalledError(`No data for ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function parseEvent(block: string): SseMessage | undefined {
  const data: string[] = [];
  let id: string | undefined;
  for (const line of block.split("\n")) {
    // Lines starting with ":" are comments (heartbeats); `event` and `retry` are not used by this API.
    const colon = line.indexOf(":");
    if (colon === 0) continue;
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "data") data.push(value);
    // The spec ignores ids containing NUL.
    else if (field === "id" && !value.includes("\0")) id = value;
  }
  return data.length > 0 ? { id, data: data.join("\n") } : undefined;
}
