import { LawSearchQuerySchema } from "@pla/shared";
import { Hono } from "hono";
import type { LawService } from "../services/laws";
import { clientAddress } from "./client-address";
import { errorBody } from "./owner";

/** 公开的只读接口：法条不是个人信息，所以不需要访客令牌。 */
export function lawRoutes(laws: LawService, clientIpHeader?: string): Hono {
  const app = new Hono();

  app.get("/search", async (c) => {
    const parsed = LawSearchQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json(errorBody("invalid_request", parsed.error.issues[0]?.message ?? "Invalid query"), 400);
    const outcome = await laws.search(clientAddress(c, clientIpHeader), parsed.data);
    if (!outcome.ok) return c.json({ error: outcome.error }, outcome.status);
    // 检索词在 URL 中，不能让共享缓存保存它们。
    c.header("Cache-Control", "private, max-age=300");
    return c.json(outcome.result);
  });

  return app;
}
