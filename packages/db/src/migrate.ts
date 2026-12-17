// 命令行入口：pnpm db:migrate。
import { applyMigrations } from "./migrations";
import { createPool } from "./pool";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is not set");

const pool = createPool({ connectionString, max: 1 });
try {
  await applyMigrations(pool);
  console.log("[db] migrations applied");
} finally {
  await pool.end();
}
