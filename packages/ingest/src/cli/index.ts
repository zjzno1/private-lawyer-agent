import { loadEnv } from "@pla/core/config";
import { createEmbedderFromEnv } from "@pla/core/retrieval";
import { applyMigrations, createDatabase, createPool } from "@pla/db";
import { indexArticles } from "../index-articles";

/** Database articles -> search index. Safe to run repeatedly; only new or changed articles are indexed. */
const env = loadEnv();
const pool = createPool({ connectionString: env.DATABASE_URL, max: 1 });
try {
  await applyMigrations(pool);
  const db = createDatabase(pool);
  const count = await indexArticles(db, createEmbedderFromEnv(env), (done, total) => {
    if (done === total || done % 320 === 0) console.log(`[data] indexed ${done}/${total}`);
  });
  console.log(count === 0 ? "[data] search index is up to date" : `[data] ${count} articles indexed`);
} finally {
  await pool.end();
}
