import { Hono } from "hono";
import { getReadiness, type ReadinessProbes } from "../services/readiness";

/**
 * - `GET /health`: liveness. Only proves the process is serving requests; never touches dependencies,
 *   so a slow database cannot make the orchestrator restart a healthy process.
 * - `GET /ready`: readiness. Checks dependencies; 503 tells the load balancer to stop routing here.
 */
export function healthRoutes(probes: ReadinessProbes, version: string): Hono {
  const app = new Hono();

  app.get("/health", (c) => c.json({ status: "ok" }));

  app.get("/ready", async (c) => {
    const readiness = await getReadiness(probes, version);
    return c.json(readiness, readiness.status === "ok" ? 200 : 503);
  });

  return app;
}
