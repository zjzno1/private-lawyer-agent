import { ChatBodySchema } from "@pla/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import type { ChatService } from "../services/chat";
import type { RateLimiter } from "../services/rate-limit";
import { clientAddress } from "./client-address";
import { errorBody, requireOwner, type OwnerEnv } from "./owner";

/** Room for the longest question, even if every character is escaped. */
const MAX_BODY_BYTES = 64 * 1024;

export interface ChatRoutesOptions {
  /** Proxies drop idle connections (often after 60-100 s), so quiet streams send a comment line. */
  heartbeatMs?: number;
  /** Header in which a proxy reports the visitor's address, e.g. cf-connecting-ip. */
  clientIpHeader?: string;
}

export function chatRoutes(
  chat: ChatService,
  limiter: RateLimiter,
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
      const parsed = ChatBodySchema.safeParse(await c.req.json().catch(() => undefined));
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const path = issue?.path.join(".");
        return c.json(errorBody("invalid_request", `${path ? `${path}: ` : ""}${issue?.message ?? "Invalid body"}`), 400);
      }

      // Counted after validation, so that a malformed request costs the visitor nothing.
      const admission = await limiter.admit(clientAddress(c, clientIpHeader), c.get("owner"));
      if (!admission.ok) {
        c.header("Retry-After", String(admission.retryAfterSeconds));
        return c.json({ error: admission.error }, 429);
      }

      // Nginx buffers responses by default, which would deliver all events at once.
      c.header("X-Accel-Buffering", "no");

      return streamSSE(c, async (stream) => {
        // The user closed the page or pressed stop: cancel the upstream call, it is billed per token.
        const controller = new AbortController();
        stream.onAbort(() => controller.abort());

        const heartbeat = setInterval(() => void stream.write(": ping\n\n"), heartbeatMs);
        try {
          for await (const event of chat.stream(c.get("owner"), parsed.data, controller.signal)) {
            await stream.writeSSE({ data: JSON.stringify(event) });
          }
        } finally {
          clearInterval(heartbeat);
          admission.release();
        }
      });
    },
  );

  return app;
}
