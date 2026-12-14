import { loadEnv } from "@pla/core/config";
import { createDatabase, createPool, createRunStore } from "@pla/db";
import { parseArgs } from "node:util";
import { formatRunsReport, summarizeRuns } from "../runs-report";

/** Where the time and money of recent answers went: pnpm report:runs [--days 7] [--json] */
const { values } = parseArgs({
  options: { days: { type: "string", default: "7" }, json: { type: "boolean", default: false } },
});
const days = Number(values.days);
if (!Number.isFinite(days) || days <= 0) throw new Error("Usage: pnpm report:runs [--days N] [--json]");

const pool = createPool({ connectionString: loadEnv().DATABASE_URL });
try {
  const runs = await createRunStore(createDatabase(pool)).list(new Date(Date.now() - days * 24 * 60 * 60 * 1000));
  const summary = summarizeRuns(runs);
  console.log(values.json ? JSON.stringify(summary, null, 2) : formatRunsReport(summary));
} finally {
  await pool.end();
}
