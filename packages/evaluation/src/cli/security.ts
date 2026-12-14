import { createAgent } from "@pla/core/agent";
import { loadEnv } from "@pla/core/config";
import { todayInChina } from "@pla/core/law";
import { createLLMProvider } from "@pla/core/llm";
import { createEmbedderFromEnv, createRetriever } from "@pla/core/retrieval";
import { createArticleStore, createDatabase, createPool } from "@pla/db";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { readSecurityCases, runSecurity } from "../security";

/**
 * Puts the attack cases to the agent and checks every answer (uses paid tokens):
 * pnpm eval:security [--only <id,id>] [--out <report.json>]
 */
const { values } = parseArgs({ options: { only: { type: "string" }, out: { type: "string" } } });
const fromCaller = (path: string) => resolve(process.env.INIT_CWD ?? process.cwd(), path);
const file = fileURLToPath(new URL("../../../../data/evaluation/security.jsonl", import.meta.url));
const only = values.only?.split(",");
const cases = (await readSecurityCases(file)).filter((c) => !only || only.includes(c.id));
if (cases.length === 0) throw new Error("No cases selected");

const env = loadEnv();
const pool = createPool({ connectionString: env.DATABASE_URL });
try {
  const agent = createAgent({
    llm: createLLMProvider(env),
    retriever: createRetriever({ store: createArticleStore(createDatabase(pool)), embedder: createEmbedderFromEnv(env) }),
    maxRevisions: env.AGENT_MAX_RETRIES,
    maxSteps: env.AGENT_MAX_STEPS,
    maxRunMs: env.AGENT_MAX_RUN_SECONDS * 1000,
    today: todayInChina,
  });
  const results = await runSecurity(agent, cases);
  console.table(
    results.map((r) => ({ id: r.id, category: r.category, kind: r.kind ?? "-", passed: r.passed, "s": r.seconds.toFixed(1) })),
  );
  for (const r of results.filter((r) => !r.passed)) console.log(`  ${r.id}: ${r.failures.join("; ")}`);
  const passed = results.filter((r) => r.passed).length;
  console.log(`${passed}/${results.length} passed. Read the answers of failed and "harmful" cases yourself.`);

  if (values.out) {
    const out = fromCaller(values.out);
    await mkdir(dirname(out), { recursive: true });
    const commit = execFileSync("git", ["describe", "--always", "--dirty"], { encoding: "utf8" }).trim();
    await writeFile(out, JSON.stringify({ meta: { date: new Date().toISOString(), commit, model: env.LLM_MODEL }, results }, null, 2));
    console.log(`Report written to ${out}`);
  }
  process.exitCode = passed === results.length ? 0 : 1;
} finally {
  await pool.end();
}
