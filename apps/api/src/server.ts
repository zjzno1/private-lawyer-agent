import { serve } from "@hono/node-server";
import { loadEnv } from "@pla/core/config";
import { createPool, pingDatabase } from "@pla/db";
import pkg from "../package.json" with { type: "json" };
import { createApp } from "./app";

const env = loadEnv();
const pool = createPool({ connectionString: env.DATABASE_URL });

const app = createApp({
  probes: { db: () => pingDatabase(pool) },
  corsOrigins: env.CORS_ORIGINS,
  version: pkg.version,
});

const server = serve({ fetch: app.fetch, port: env.API_PORT }, (info) => {
  console.log(`[api] listening on http://localhost:${info.port}`);
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[api] ${signal} received, shutting down`);
  server.close();
  await pool.end();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
