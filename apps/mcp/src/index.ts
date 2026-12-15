import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadEnv } from "@pla/core/config";
import { todayInChina } from "@pla/core/law";
import { createEmbedderFromEnv, createRetriever } from "@pla/core/retrieval";
import { createArticleStore, createDatabase, createPool } from "@pla/db";
import pkg from "../package.json" with { type: "json" };
import { createLegalServer } from "./server";

// stdout carries the protocol messages. Anything printed there breaks the client, so all logs go to stderr.
console.log = console.error;

const env = loadEnv();
const pool = createPool({ connectionString: env.DATABASE_URL, max: 2 });
const retriever = createRetriever({
  store: createArticleStore(createDatabase(pool)),
  embedder: createEmbedderFromEnv(env),
  onDegraded: (err) => console.error("[mcp] embedding service failed:", err instanceof Error ? err.message : err),
});

const server = createLegalServer({ retriever, today: todayInChina, version: pkg.version });
await server.connect(new StdioServerTransport());
console.error("[mcp] ready on stdio");

// The client ends the session by closing stdin.
const stop = async () => {
  await server.close();
  await pool.end();
  process.exit(0);
};
process.stdin.on("close", () => void stop());
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
