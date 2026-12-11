import { createDatabase, createPool, migrateDatabase, type Database } from "../src/index";
import { randomUUID } from "node:crypto";

const url = process.env.DATABASE_URL;
export const hasDatabase = Boolean(url);

export interface TestDatabase {
  db: Database;
  pool: ReturnType<typeof createPool>;
  drop(): Promise<void>;
}

/** Creates a migrated throwaway database, so the developer's data is never touched. */
export async function createTestDatabase(): Promise<TestDatabase> {
  if (!url) throw new Error("DATABASE_URL is not set");
  const name = `pla_test_${randomUUID().slice(0, 8)}`;
  const admin = createPool({ connectionString: url, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);

  const testUrl = new URL(url);
  testUrl.pathname = `/${name}`;
  const pool = createPool({ connectionString: testUrl.href });
  const drop = async () => {
    await pool.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  };
  try {
    const db = createDatabase(pool);
    await migrateDatabase(db);
    return { db, pool, drop };
  } catch (err) {
    await drop();
    throw err;
  }
}
