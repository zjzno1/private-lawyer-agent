import type { Readiness } from "@pla/shared";

/** 依赖检查函数。依赖可用时必须返回 true，不应抛出异常。 */
export type Probe = () => Promise<boolean>;

export interface ReadinessProbes {
  db: Probe;
}

/** 即使检查函数抛出异常，也只算作不可用。 */
async function safeProbe(probe: Probe): Promise<"up" | "down"> {
  try {
    return (await probe()) ? "up" : "down";
  } catch {
    return "down";
  }
}

/** 汇总各依赖的状态。 */
export async function getReadiness(probes: ReadinessProbes, version: string): Promise<Readiness> {
  const db = await safeProbe(probes.db);
  return {
    status: db === "up" ? "ok" : "degraded",
    checks: { db },
    version,
  };
}
