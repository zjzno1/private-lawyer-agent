import { createAgent } from "@pla/core/agent";
import { loadEnv } from "@pla/core/config";
import { createLLMProvider } from "@pla/core/llm";
import { createEmbedderFromEnv, createRetriever, type Retriever } from "@pla/core/retrieval";
import { createArticleStore, createDatabase, createPool } from "@pla/db";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { agentContestant, closedBookContestant, readExamCases, runExam, type Contestant, type ExamResult } from "../exam";
import { mean, percentile, wilsonInterval } from "../metrics";

/**
 * Compares the agent with the same model answering from memory:
 * pnpm eval:exam --file <questions.jsonl> [--split dev|test] [--runs 1] [--only agent|closed-book] [--out <report.json>]
 */
const { values } = parseArgs({
  options: {
    file: { type: "string" },
    split: { type: "string", default: "dev" },
    runs: { type: "string", default: "1" },
    only: { type: "string" },
    out: { type: "string" },
  },
});
if (!values.file) throw new Error("Usage: pnpm eval:exam --file <questions.jsonl> [--split dev|test] [--runs 1] [--out <report.json>]");
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs must be a positive whole number");

// pnpm runs this from the package folder; paths are meant relative to where the command was typed.
const fromCaller = (path: string) => resolve(process.env.INIT_CWD ?? process.cwd(), path);
const file = fromCaller(values.file);
const cases = (await readExamCases(file)).filter((c) => c.split === values.split);
if (cases.length === 0) throw new Error(`No cases in split "${values.split}"`);

const env = loadEnv();
const pool = createPool({ connectionString: env.DATABASE_URL });
try {
  const llm = createLLMProvider(env);
  const inner = createRetriever({ store: createArticleStore(createDatabase(pool)), embedder: createEmbedderFromEnv(env) });
  // Numbers from a keyword-only fallback must never be reported as the result of the full pipeline.
  const retriever: Retriever = {
    async search(request) {
      const result = await inner.search(request);
      if (result.degraded) throw new Error("The embedding service failed during the evaluation");
      return result;
    },
  };
  const contestants: Record<string, Contestant> = {
    agent: agentContestant(
      (asOf) =>
        createAgent({
          llm,
          retriever,
          maxRevisions: env.AGENT_MAX_RETRIES,
          maxSteps: env.AGENT_MAX_STEPS,
          maxRunMs: env.AGENT_MAX_RUN_SECONDS * 1000,
          today: () => asOf,
        }),
      retriever,
    ),
    "closed-book": closedBookContestant(llm, retriever),
  };
  if (values.only && !contestants[values.only]) throw new Error(`Unknown contestant "${values.only}"`);

  const report: Record<string, ExamResult[][]> = {};
  const table: Record<string, Record<string, string | number>> = {};
  const meta = {
    date: new Date().toISOString(),
    commit: execFileSync("git", ["describe", "--always", "--dirty"], { encoding: "utf8" }).trim(),
    model: env.LLM_MODEL,
    split: values.split,
    questionsSha256: createHash("sha256").update(await readFile(file)).digest("hex"),
  };
  // Saved after every run, so that a later failure does not lose answers that were paid for.
  const save = async () => {
    if (!values.out) return;
    const out = fromCaller(values.out);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, JSON.stringify({ meta, report }, null, 2));
  };
  for (const [name, contestant] of Object.entries(contestants)) {
    if (values.only && values.only !== name) continue;
    report[name] = [];
    for (let run = 1; run <= runs; run++) {
      const results = await runExam(contestant, cases);
      report[name].push(results);
      await save();
      table[runs > 1 ? `${name} #${run}` : name] = summarize(results);
      for (const r of results.filter((r) => r.outcome !== "correct")) {
        const testCase = cases.find((c) => c.id === r.id)!;
        const detail = r.outcome === "error" ? r.text : `${r.choice ?? "-"} instead of ${testCase.answer.join("")}`;
        console.log(`  ${name} #${run} ${r.id} ${r.outcome}: ${detail}${r.missing?.length ? ` (missing ${r.missing.join(", ")})` : ""}`);
      }
    }
  }
  console.table(table);

  if (values.out) console.log(`Report written to ${fromCaller(values.out)}`);
} finally {
  await pool.end();
}

function summarize(results: ExamResult[]) {
  const correct = results.filter((r) => r.outcome === "correct").length;
  const [low, high] = wilsonInterval(correct, results.length);
  const sum = (key: "total" | "exact" | "altered" | "unknown") => results.reduce((n, r) => n + r.quotes[key], 0);
  const seconds = results.map((r) => r.seconds);
  const costs = results.flatMap((r) => r.costUsd ?? []);
  return {
    correct: `${correct}/${results.length}`,
    "accuracy (95% CI)": `${(correct / results.length).toFixed(2)} (${low.toFixed(2)}-${high.toFixed(2)})`,
    "quotes exact": `${sum("exact")}/${sum("total")}`,
    altered: sum("altered"),
    "not stored": sum("unknown"),
    "p50 s": percentile(seconds, 0.5).toFixed(1),
    "p95 s": percentile(seconds, 0.95).toFixed(1),
    "avg $": mean(costs).toFixed(4),
  };
}
