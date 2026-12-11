/**
 * Yields the `data` payload of each server-sent event in a byte stream.
 *
 * `EventSource` only supports GET, so POST streams are read with fetch and parsed here. Network chunks
 * do not line up with events: one chunk may hold several events, half an event, or half a character.
 */
export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      // `stream: true` keeps an incomplete multi-byte character for the next chunk.
      buffer += decoder.decode(value, { stream: !done });
      // A chunk may end between "\r" and "\n"; hold the "\r" back until the next chunk arrives.
      const held = !done && buffer.endsWith("\r") ? "\r" : "";
      buffer = buffer.slice(0, buffer.length - held.length).replace(/\r\n?/g, "\n");

      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const data = parseEvent(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (data !== undefined) yield data;
      }
      buffer += held;
      // An event without its closing blank line is incomplete and is dropped, as the spec requires.
      if (done) return;
    }
  } finally {
    // Reached on early exit too; cancelling closes the connection so the server stops generating.
    await reader.cancel().catch(() => undefined);
  }
}

function parseEvent(block: string): string | undefined {
  const data = block
    .split("\n")
    // Lines starting with ":" are comments (heartbeats); other fields are not used by this API.
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, ""));
  return data.length > 0 ? data.join("\n") : undefined;
}
