import { loadEnv } from "@pla/core/config";
import { createDatabase, createPool, createRunStore } from "@pla/db";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { formatRunsReport, summarizeRuns } from "../runs-report";
import { pickRuns, renderTraceHtml } from "../trace-html";

/**
 * 近期回答的时间和费用花在了哪里：
 * pnpm report:runs [--days 7] [--version <Agent 版本>] [--json | --html <文件> [--slowest 20]]
 */
const { values } = parseArgs({
  options: {
    days: { type: "string", default: "7" },
    version: { type: "string" },
    json: { type: "boolean", default: false },
    html: { type: "string" },
    slowest: { type: "string", default: "20" },
  },
});
const days = Number(values.days);
const slowest = Number(values.slowest);
if (!Number.isFinite(days) || days <= 0 || !Number.isInteger(slowest) || slowest < 0) {
  throw new Error("Usage: pnpm report:runs [--days N] [--version V] [--json | --html FILE [--slowest N]]");
}

const pool = createPool({ connectionString: loadEnv().DATABASE_URL });
try {
  const all = await createRunStore(createDatabase(pool)).list(new Date(Date.now() - days * 24 * 60 * 60 * 1000));
  const runs = values.version ? all.filter((r) => r.agentVersion === values.version) : all;
  const summary = summarizeRuns(runs);
  if (values.html) {
    // pnpm 在包目录中执行脚本；而路径是相对于输入命令时所在的目录。
    const file = resolve(process.env.INIT_CWD ?? process.cwd(), values.html);
    await writeFile(file, renderTraceHtml(summary, pickRuns(runs, slowest)));
    console.log(`wrote ${file}: ${runs.length} runs`);
  } else {
    console.log(values.json ? JSON.stringify(summary, null, 2) : formatRunsReport(summary));
  }
} finally {
  await pool.end();
}
