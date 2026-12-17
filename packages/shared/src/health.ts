import { z } from "zod";

export const DependencyStatusSchema = z.enum(["up", "down"]);
export type DependencyStatus = z.infer<typeof DependencyStatusSchema>;

/** `GET /ready` 的响应。API（提供方）和网页端（使用方）共用，任何一边改动，类型检查都能发现。 */
export const ReadinessSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  checks: z.object({
    db: DependencyStatusSchema,
  }),
  /** 正在运行的 API 的版本。 */
  version: z.string(),
});
export type Readiness = z.infer<typeof ReadinessSchema>;
