import { loadEnv } from "@pla/core/config";
import { createEmbedderFromEnv } from "@pla/core/retrieval";
import { applyMigrations, createDatabase, createPool } from "@pla/db";
import { indexArticles } from "../index-articles";

/** 数据库中的条文 -> 检索索引。可以重复执行，只处理新增或改变的条文。 */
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
