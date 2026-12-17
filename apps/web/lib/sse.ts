export interface SseMessage {
  /** 事件的 `id` 字段（如果有）。 */
  id?: string;
  data: string;
}

/** 连接长时间没有任何数据时抛出。 */
export class StreamStalledError extends Error {
  override name = "StreamStalledError";
}

/**
 * 逐个产生字节流中的服务端事件（SSE）。
 * `EventSource` 只支持 GET，所以 POST 的流用 fetch 读取，再在这里解析。网络数据块与事件并不对齐：
 * 一个数据块可能包含多个事件、半个事件，甚至半个字符。
 * `idleMs`：服务端每 15 秒发送一次心跳。如果连接沉默的时间远超过这个间隔，说明它已经断开却没有关闭，
 * 这在手机休眠或切换网络时会发生；继续等待就会永远卡住。
 */
export async function* readSse(body: ReadableStream<Uint8Array>, { idleMs }: { idleMs?: number } = {}): AsyncGenerator<SseMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await (idleMs ? withTimeout(reader.read(), idleMs) : reader.read());
      // `stream: true` 会把不完整的多字节字符留给下一个数据块。
      buffer += decoder.decode(value, { stream: !done });
      // 数据块可能正好在 "\r" 和 "\n" 之间断开；先留下 "\r"，等下一个数据块到达再处理。
      const held = !done && buffer.endsWith("\r") ? "\r" : "";
      buffer = buffer.slice(0, buffer.length - held.length).replace(/\r\n?/g, "\n");

      // 空行表示一个事件结束，把缓冲区中所有完整的事件都取出来。
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const message = parseEvent(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (message) yield message;
      }
      buffer += held;
      // 没有以空行结束的事件是不完整的，按照规范丢弃。
      if (done) return;
    }
  } finally {
    // 提前退出时也会执行到这里；取消读取会关闭连接。
    await reader.cancel().catch(() => undefined);
  }
}

/** 给 Promise 加上超时。 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StreamStalledError(`No data for ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 解析一个事件块；没有 data 行（例如只有心跳）时返回 undefined。 */
function parseEvent(block: string): SseMessage | undefined {
  const data: string[] = [];
  let id: string | undefined;
  for (const line of block.split("\n")) {
    // 以 ":" 开头的行是注释（心跳）；这个 API 不使用 `event` 和 `retry`。
    const colon = line.indexOf(":");
    if (colon === 0) continue;
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "data") data.push(value);
    // 规范要求忽略含有 NUL 的 id。
    else if (field === "id" && !value.includes("\0")) id = value;
  }
  return data.length > 0 ? { id, data: data.join("\n") } : undefined;
}
