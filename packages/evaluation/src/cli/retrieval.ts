import { loadEnv } from "@pla/core/config";
import { createEmbedderFromEnv, createRetriever } from "@pla/core/retrieval";
import { createArticleStore, createDatabase, createPool } from "@pla/db";
import { parseArgs } from "node:util";
import { readRetrievalCases } from "../dataset";
import { evaluateRetrieval } from "../evaluate";

/** Compares the search methods on one split: pnpm eval:retrieval [--split dev|test] */
const { values } = parseArgs({ options: { split: { type: "string", default: "test" } } });
const cases = (await readRetrievalCases()).filter((c) => c.split === values.split);
if (cases.length === 0) throw new Error(`No cases in split "${values.split}"`);

const env = loadEnv();
const pool = createPool({ connectionString: env.DATABASE_URL });
try {
  const store = createArticleStore(createDatabase(pool));
  const embedder = createEmbedderFromEnv(env);
  // Loads the model first, so that its start-up time does not distort the latency.
  await embedder.embed(["warm-up"]);

  const table: Record<string, Record<string, string | number>> = {};
  for (const [name, methods] of Object.entries({
    keyword: { keyword: true, vector: false },
    vector: { keyword: false, vector: true },
    hybrid: { keyword: true, vector: true },
  })) {
    const report = await evaluateRetrieval(createRetriever({ store, embedder, methods }), cases);
    table[name] = {
      cases: report.cases,
      "recall@5": report.recallAt5.toFixed(3),
      "recall@10": report.recallAt10.toFixed(3),
      "mrr@10": report.mrrAt10.toFixed(3),
      "p95 ms": Math.round(report.p95Ms),
    };
    console.log(`\n${name}: ${report.misses.length} case(s) with missing articles`);
    for (const m of report.misses) console.log(`  ${m.id} ${m.query} -> ${m.missing.join(", ")}`);
  }
  console.table(table);
} finally {
  await pool.end();
}
