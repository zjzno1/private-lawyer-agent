import type { ApiError } from "@pla/shared";
import { createMiddleware } from "hono/factory";
import { ownerFrom } from "../services/conversations";

export type OwnerEnv = { Variables: { owner: string } };

export function errorBody(code: ApiError["code"], message: string): { error: ApiError } {
  return { error: { code, message } };
}

/** Rejects requests without a visitor token and passes on whose conversations may be touched. */
export const requireOwner = createMiddleware<OwnerEnv>(async (c, next) => {
  const owner = ownerFrom(c.req.header("Authorization"));
  if (!owner) return c.json(errorBody("unauthorized", "A visitor token of at least 32 characters is required"), 401);
  c.set("owner", owner);
  await next();
});
