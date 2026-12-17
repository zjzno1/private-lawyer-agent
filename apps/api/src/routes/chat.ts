import { API_KEY_HEADER, ApiKeySchema, ChatBodySchema } from "@pla/shared";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import type { ChatService } from "../services/chat";
import type { RateLimiter } from "../services/rate-limit";
import type { RunRegistry } from "../services/runs";
import { clientAddress } from "./client-address";
import { errorBody, readBody, requireOwner, type OwnerEnv } from "./owner";

/** 足够容纳最长的问题，即使每个字符都被转义。 */
const MAX_BODY_BYTES = 64 * 1024;

export interface ChatRoutesOptions {
  /** 代理会断开空闲的连接（通常在 60-100 秒后），所以没有新内容时要定期发送一行注释。 */
  heartbeatMs?: number;
  /** 代理用来传递访客地址的请求头，例如 cf-connecting-ip。 */
  clientIpHeader?: string;
  /** 见 RunRegistryOptions.graceMs。 */
  reconnectGraceMs?: number;
}

/**
 * 以 SSE 发送一次运行的事件。每个事件的 `id` 是 `<run>:<seq>`，客户端凭它就能重新连接：浏览器的 EventSource
 * 会把它放在 `Last-Event-ID` 中发回来。
 */
function streamRun(
  c: Context<OwnerEnv>,
  runs: RunRegistry,
  runId: string,
  after: number,
  heartbeatMs: number,
  /** 用于新问题：如果客户端在得知运行 id 之前就离开了，就不可能再接回来，所以直接取消。 */
  cancelIfUnseen = false,
) {
  const owner = c.get("owner");
  // Nginx 默认会缓冲响应，导致所有事件攒到最后一起送达。
  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (stream) => {
    const left = new AbortController();
    let seen = false;
    const leave = () => {
      left.abort();
      if (cancelIfUnseen && !seen) runs.cancel(owner, runId);
    };
    stream.onAbort(leave);
    // 客户端可能在这个回调执行之前就离开了；在那之后添加的监听器不会被调用。
    if (stream.aborted) leave();
    // 以冒号开头的行是 SSE 注释，客户端会忽略，只用来保持连接。
    const heartbeat = setInterval(() => void stream.write(": ping\n\n"), heartbeatMs);
    try {
      const events = runs.follow(owner, runId, after, left.signal);
      if (!events) return;
      for await (const { seq, event } of events) {
        await stream.writeSSE({ id: `${runId}:${seq}`, data: JSON.stringify(event) });
        seen = true;
      }
    } finally {
      clearInterval(heartbeat);
    }
  });
}

const RunId = z.uuid();
const After = z.coerce.number().int().min(0).max(10_000);

/** 提问、查询运行、重新连接和取消接口。 */
export function chatRoutes(
  chat: ChatService,
  limiter: RateLimiter,
  runs: RunRegistry,
  { heartbeatMs = 15_000, clientIpHeader }: ChatRoutesOptions = {},
): Hono<OwnerEnv> {
  const app = new Hono<OwnerEnv>();

  app.post(
    "/chat",
    requireOwner,
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.json(errorBody("invalid_request", "Request body is too large"), 413),
    }),
    async (c) => {
      const body = await readBody(c, ChatBodySchema);
      if (!body.ok) return body.response;

      // 可选。空的请求头当作没有；格式不对的密钥在消耗提问次数之前就拒绝。
      const apiKey = ApiKeySchema.optional().safeParse(c.req.header(API_KEY_HEADER) || undefined);
      if (!apiKey.success) return c.json(errorBody("api_key_invalid", "API key 的格式不正确，请重新填写。"), 400);

      const owner = c.get("owner");
      // 校验通过之后才计数，所以格式错误的请求不消耗访客的次数。
      const admission = await limiter.admit(clientAddress(c, clientIpHeader), owner);
      if (!admission.ok) {
        c.header("Retry-After", String(admission.retryAfterSeconds));
        return c.json({ error: admission.error }, 429);
      }

      // 名额一直占用到回答结束，而不是到这个连接断开为止。
      // 登录用户关闭页面后，回答继续生成；访客则只等待一段时间。
      const keepAlive = Boolean(c.get("session"));
      const runId = runs.start(owner, keepAlive, (signal) => chat.stream(owner, body.data, signal, apiKey.data), admission.release);
      return streamRun(c, runs, runId, 0, heartbeatMs, true);
    },
  );

  const notFound = errorBody("not_found", "这个回答已经结束或不存在，请刷新对话查看。");

  /** 某个对话正在生成的回答，例如刷新页面之后查询。 */
  app.get("/runs", requireOwner, (c) => {
    const conversationId = z.uuid().safeParse(c.req.query("conversationId"));
    const runId = conversationId.success ? runs.active(c.get("owner"), conversationId.data) : undefined;
    c.header("Cache-Control", "no-store");
    return runId ? c.json({ runId }) : c.json(notFound, 404);
  });

  /** 重新连接到一次运行。`after` 或 `Last-Event-ID` 说明客户端已经收到了哪些事件。 */
  app.get("/runs/:id/events", requireOwner, (c) => {
    const runId = RunId.safeParse(c.req.param("id"));
    const lastEventId = c.req.header("Last-Event-ID")?.split(":");
    const after = After.safeParse(
      c.req.query("after") ?? (lastEventId?.[0] === c.req.param("id") ? lastEventId[1] : undefined) ?? 0,
    );
    if (!runId.success || !after.success) return c.json(notFound, 404);
    // 在这里检查，这样未知的运行会返回 404，而不是一个空的流。
    if (!runs.exists(c.get("owner"), runId.data)) return c.json(notFound, 404);
    return streamRun(c, runs, runId.data, after.data, heartbeatMs);
  });

  /** 用户点击“停止”：真正取消服务端的生成。 */
  app.post("/runs/:id/cancel", requireOwner, (c) => {
    const runId = RunId.safeParse(c.req.param("id"));
    return runId.success && runs.cancel(c.get("owner"), runId.data) ? c.body(null, 204) : c.json(notFound, 404);
  });

  return app;
}
