import { Hono } from "hono";
import { getReadiness, type ReadinessProbes } from "../services/readiness";

/**
 * - `GET /health`：存活检查。只说明进程能处理请求，从不访问依赖，所以数据库变慢时，
 * 编排系统不会误把正常的进程重启。
 * - `GET /ready`：就绪检查。会检查依赖；返回 503 表示让负载均衡停止向这里转发请求。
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
