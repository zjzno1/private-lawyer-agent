// MCP 服务的入口，通过标准输入输出与 MCP 客户端（例如 Claude Desktop）通信。
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadEnv } from "@pla/core/config";
import { todayInChina } from "@pla/core/law";
import { createEmbedderFromEnv, createRetriever } from "@pla/core/retrieval";
import { createArticleStore, createDatabase, createPool } from "@pla/db";
import pkg from "../package.json" with { type: "json" };
import { createLegalServer } from "./server";

// stdout 用来传送协议消息，往里打印任何内容都会破坏通信，所以日志全部输出到 stderr。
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

// 客户端通过关闭 stdin 来结束会话。
const stop = async () => {
  await server.close();
  await pool.end();
  process.exit(0);
};
process.stdin.on("close", () => void stop());
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
