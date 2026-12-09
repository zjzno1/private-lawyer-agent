import { z } from "zod";

export const DependencyStatusSchema = z.enum(["up", "down"]);
export type DependencyStatus = z.infer<typeof DependencyStatusSchema>;

/**
 * Response of `GET /ready`. Shared by the API (producer) and the web app (consumer),
 * so a change on either side is caught by the type checker.
 */
export const ReadinessSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  checks: z.object({
    db: DependencyStatusSchema,
  }),
  /** Version of the running API build. */
  version: z.string(),
});
export type Readiness = z.infer<typeof ReadinessSchema>;
