import { planResearch, searchAll } from "@pla/core/agent";
import { loadEnv } from "@pla/core/config";
import { createLLMProvider } from "@pla/core/llm";
import { createEmbedderFromEnv, createRetriever } from "@pla/core/retrieval";
import { createArticleStore, createDatabase, createPool } from "@pla/db";
import { parseArgs } from "node:util";
import { readRetrievalCases } from "../dataset";
import { evaluateRetrieval, idsOf, type Search } from "../evaluate";

/**
 * Compares the search methods on one split: pnpm eval:retrieval [--split dev|test] [--rewrite]
 * "--rewrite" adds the agent's query rewriting, which calls the LLM once per case.
 */
const { values } = parseArgs({
  options: { split: { type: "string", default: "test" }, rewrite: { type: "boolean", default: false } },
});
const cases = (await readRetrievalCases()).filter((c) => c.split === values.split);
if (cases.length === 0) throw new Error(`No cases in split "${values.split}"`);

const env = loadEnv();
const pool = createPool({ connectionString: env.DATABASE_URL });
try {
  const store = createArticleStore(createDatabase(pool));
  const embedder = createEmbedderFromEnv(env);
  // Loads the model first, so that its start-up time does not distort the latency.
  await embedder.embed(["warm-up"]);

  const direct = (methods: { keyword: boolean; vector: boolean }): Search => {
    const retriever = createRetriever({ store, embedder, methods });
    return async (c) => idsOf(await retriever.search({ query: c.query, asOf: c.asOf, limit: 10 }));
  };
  const searches: Record<string, Search> = {
    keyword: direct({ keyword: true, vector: false }),
    vector: direct({ keyword: false, vector: true }),
    hybrid: direct({ keyword: true, vector: true }),
  };
  if (values.rewrite) {
    const llm = createLLMProvider(env);
    const retriever = createRetriever({ store, embedder });
    searches["hybrid + rewrite"] = async (c) => {
      const { data } = await planResearch(llm, [{ role: "user", content: c.query }], c.asOf);
      // Asking back or declining means that nothing was found for this query.
      if (data.route !== "research") {
        console.log(`  ${c.id} was not searched (${data.route})`);
        return [];
      }
      return idsOf(await searchAll(retriever, [c.query, ...data.queries], [c.asOf]));
    };
  }

  const table: Record<string, Record<string, string | number>> = {};
  for (const [name, search] of Object.entries(searches)) {
    const report = await evaluateRetrieval(search, cases);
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
