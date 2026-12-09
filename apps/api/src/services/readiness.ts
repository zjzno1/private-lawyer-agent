import type { Readiness } from "@pla/shared";

/** A dependency probe. Must resolve (never reject) to true when the dependency is usable. */
export type Probe = () => Promise<boolean>;

export interface ReadinessProbes {
  db: Probe;
}

async function safeProbe(probe: Probe): Promise<"up" | "down"> {
  try {
    return (await probe()) ? "up" : "down";
  } catch {
    return "down";
  }
}

export async function getReadiness(probes: ReadinessProbes, version: string): Promise<Readiness> {
  const db = await safeProbe(probes.db);
  return {
    status: db === "up" ? "ok" : "degraded",
    checks: { db },
    version,
  };
}
