import { LawSearchQuerySchema } from "@pla/shared";
import { Hono } from "hono";
import type { LawService } from "../services/laws";
import { clientAddress } from "./client-address";
import { errorBody } from "./owner";

/** Public and read-only: statute text is not personal, so no visitor token is needed. */
export function lawRoutes(laws: LawService, clientIpHeader?: string): Hono {
  const app = new Hono();

  app.get("/search", async (c) => {
    const parsed = LawSearchQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json(errorBody("invalid_request", parsed.error.issues[0]?.message ?? "Invalid query"), 400);
    const outcome = await laws.search(clientAddress(c, clientIpHeader), parsed.data);
    if (!outcome.ok) return c.json({ error: outcome.error }, outcome.status);
    // The search words are in the URL; shared caches must not keep them.
    c.header("Cache-Control", "private, max-age=300");
    return c.json(outcome.result);
  });

  return app;
}
