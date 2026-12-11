import { loadEnv } from "@pla/core/config";
import { formatArticleLabel } from "@pla/core/law";
import { createEmbedderFromEnv, createRetriever } from "@pla/core/retrieval";
import { createArticleStore, createDatabase, createPool } from "@pla/db";
import { parseArgs } from "node:util";

/** Tries a query by hand: pnpm data:search "违约金太高" --as-of 2019-06-01 */
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "as-of": { type: "string" }, limit: { type: "string", default: "5" } },
});
const query = positionals.filter((p) => p !== "--").join(" ");
if (!query) throw new Error('Usage: pnpm data:search "<query>" [--as-of YYYY-MM-DD] [--limit N]');
// "sv-SE" formats as YYYY-MM-DD; the date is taken in China, where the law applies.
const asOf = values["as-of"] ?? new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });

const env = loadEnv();
const pool = createPool({ connectionString: env.DATABASE_URL });
try {
  const retriever = createRetriever({
    store: createArticleStore(createDatabase(pool)),
    embedder: createEmbedderFromEnv(env),
  });
  const { evidence, degraded } = await retriever.search({ query, asOf, limit: Number(values.limit) });
  console.log(`as of ${asOf}${degraded ? " (embedding service unavailable, keyword results only)" : ""}`);
  for (const e of evidence) {
    const { cited, keywordRank = "-", vectorRank = "-" } = e.match;
    const how = `${cited ? "cited, " : ""}keyword ${keywordRank}, vector ${vectorRank}`;
    console.log(`\n${e.lawShortTitle}${formatArticleLabel(e.number)}${e.inForce ? "" : " [not in force]"} (${how})\n${e.text}`);
  }
} finally {
  await pool.end();
}
