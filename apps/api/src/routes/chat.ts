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

/** Room for the longest question, even if every character is escaped. */
const MAX_BODY_BYTES = 64 * 1024;

export interface ChatRoutesOptions {
  /** Proxies drop idle connections (often after 60-100 s), so quiet streams send a comment line. */
  heartbeatMs?: number;
  /** Header in which a proxy reports the visitor's address, e.g. cf-connecting-ip. */
  clientIpHeader?: string;
  /** See RunRegistryOptions.graceMs. */
  reconnectGraceMs?: number;
}

/**
 * Sends the events of a run as SSE. Each event's `id` is `<run>:<seq>`, which is all a client needs to
 * reconnect: it is what a browser's EventSource would send back as `Last-Event-ID`.
 */
function streamRun(
  c: Context<OwnerEnv>,
  runs: RunRegistry,
  runId: string,
  after: number,
  heartbeatMs: number,
  /** For a new question: if the client leaves before it has heard of the run, it can never come back to it. */
  cancelIfUnseen = false,
) {
  const owner = c.get("owner");
  // Nginx buffers responses by default, which would deliver all events at once.
  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (stream) => {
    const left = new AbortController();
    let seen = false;
    const leave = () => {
      left.abort();
      if (cancelIfUnseen && !seen) runs.cancel(owner, runId);
    };
    stream.onAbort(leave);
    // The client may have gone before this callback ran; listeners added after that are never called.
    if (stream.aborted) leave();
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

      // Optional. An empty header counts as none; a malformed key is refused before it costs a question.
      const apiKey = ApiKeySchema.optional().safeParse(c.req.header(API_KEY_HEADER) || undefined);
      if (!apiKey.success) return c.json(errorBody("api_key_invalid", "API key 的格式不正确，请重新填写。"), 400);

      const owner = c.get("owner");
      // Counted after validation, so that a malformed request costs the visitor nothing.
      const admission = await limiter.admit(clientAddress(c, clientIpHeader), owner);
      if (!admission.ok) {
        c.header("Retry-After", String(admission.retryAfterSeconds));
        return c.json({ error: admission.error }, 429);
      }

      // The place is held until the answer ends, not until this connection does.
      const keepAlive = Boolean(c.get("session"));
      const runId = runs.start(owner, keepAlive, (signal) => chat.stream(owner, body.data, signal, apiKey.data), admission.release);
      return streamRun(c, runs, runId, 0, heartbeatMs, true);
    },
  );

  const notFound = errorBody("not_found", "这个回答已经结束或不存在，请刷新对话查看。");

  /** The answer being written for a conversation, e.g. after a reload. */
  app.get("/runs", requireOwner, (c) => {
    const conversationId = z.uuid().safeParse(c.req.query("conversationId"));
    const runId = conversationId.success ? runs.active(c.get("owner"), conversationId.data) : undefined;
    c.header("Cache-Control", "no-store");
    return runId ? c.json({ runId }) : c.json(notFound, 404);
  });

  /** Reconnects to a run. `after` or `Last-Event-ID` says which events the client already has. */
  app.get("/runs/:id/events", requireOwner, (c) => {
    const runId = RunId.safeParse(c.req.param("id"));
    const lastEventId = c.req.header("Last-Event-ID")?.split(":");
    const after = After.safeParse(
      c.req.query("after") ?? (lastEventId?.[0] === c.req.param("id") ? lastEventId[1] : undefined) ?? 0,
    );
    if (!runId.success || !after.success) return c.json(notFound, 404);
    // Checked here so that an unknown run is a 404, not an empty stream.
    if (!runs.exists(c.get("owner"), runId.data)) return c.json(notFound, 404);
    return streamRun(c, runs, runId.data, after.data, heartbeatMs);
  });

  app.post("/runs/:id/cancel", requireOwner, (c) => {
    const runId = RunId.safeParse(c.req.param("id"));
    return runId.success && runs.cancel(c.get("owner"), runId.data) ? c.body(null, 204) : c.json(notFound, 404);
  });

  return app;
}
