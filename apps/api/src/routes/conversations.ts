import { Hono } from "hono";
import { z } from "zod";
import type { ConversationService } from "../services/conversations";
import { errorBody, requireOwner, type OwnerEnv } from "./owner";

const Id = z.uuid();

/** 历史对话接口：列表、读取、删除。全部需要身份。 */
export function conversationRoutes(conversations: ConversationService): Hono<OwnerEnv> {
  const app = new Hono<OwnerEnv>();
  app.use("*", requireOwner);
  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.get("/", async (c) => c.json(await conversations.list(c.get("owner"))));

  // 格式错误的 id、已删除的对话和别人的对话，从外部看完全一样，不会泄露对话是否存在。
  const notFound = errorBody("not_found", "这个对话不存在或已被删除。");

  app.get("/:id", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const found = id.success ? await conversations.get(c.get("owner"), id.data) : undefined;
    return found ? c.json(found) : c.json(notFound, 404);
  });

  app.delete("/:id", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const removed = id.success && (await conversations.remove(c.get("owner"), id.data));
    return removed ? c.body(null, 204) : c.json(notFound, 404);
  });

  return app;
}
