import { applyMigrations, createDatabase, createPool } from "@pla/db";
import { readArticles, readManifest } from "../data-dir";
import { importLaw } from "../import";

/** data/laws/*.jsonl -> 数据库。可以重复执行。 */
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is not set");

const pool = createPool({ connectionString, max: 1 });
try {
  // 也会创建 Agent 的 checkpoint 表，所以只执行这一步，数据库就是完整的。
  await applyMigrations(pool);
  const db = createDatabase(pool);
  for (const entry of await readManifest()) {
    const result = await importLaw(db, entry, await readArticles(entry.version.id));
    console.log(`[data] ${entry.version.id}:`, JSON.stringify(result));
  }
} finally {
  await pool.end();
}
