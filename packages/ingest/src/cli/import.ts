import { applyMigrations, createDatabase, createPool } from "@pla/db";
import { readArticles, readManifest } from "../data-dir";
import { importLaw } from "../import";

/** data/laws/*.jsonl -> database. Safe to run repeatedly. */
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is not set");

const pool = createPool({ connectionString, max: 1 });
try {
  // Includes the agent's checkpoint tables, so a database set up by this step alone is complete.
  await applyMigrations(pool);
  const db = createDatabase(pool);
  for (const entry of await readManifest()) {
    const result = await importLaw(db, entry, await readArticles(entry.version.id));
    console.log(`[data] ${entry.version.id}:`, JSON.stringify(result));
  }
} finally {
  await pool.end();
}
