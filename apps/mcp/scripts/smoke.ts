/**
 * 像 MCP 宿主程序那样通过 stdio 启动服务，列出工具，并用真实的数据库和向量服务把每个工具调用一次：pnpm
 * --filter @pla/mcp smoke
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({ command: "pnpm", args: ["--silent", "start"], stderr: "inherit" });
const client = new Client({ name: "smoke", version: "0.0.0" });
const started = Date.now();
await client.connect(transport);
console.log(`connected in ${Date.now() - started} ms`);
console.log("tools:", (await client.listTools()).tools.map((t) => t.name).join(", "));

async function show(name: string, args: Record<string, unknown>): Promise<void> {
  const t = Date.now();
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[])[0]?.text ?? "";
  console.log(`\n# ${name} ${JSON.stringify(args)} (${Date.now() - t} ms)${result.isError ? " ERROR" : ""}\n${text.slice(0, 600)}`);
}

await show("search_laws", { query: "定金 数额 上限", limit: 2 });
await show("get_article", { citation: "合同法第一百一十四条", as_of: "2019-06-01" });
await show("get_article", { citation: "合同法第一百一十四条" });
await show("verify_quote", { citation: "民法典第586条", quote: "不得超过主合同标的额的百分之三十" });
await show("search_laws", { query: "定金", as_of: "2026-02-30" });
await client.close();
