import { setupCheckpointer } from "./checkpoints";
import { createDatabase, migrateDatabase } from "./client";
import { createPool } from "./pool";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is not set");

const pool = createPool({ connectionString, max: 1 });
try {
  await migrateDatabase(createDatabase(pool));
  // The agent's saved steps live in tables the checkpointer library creates and upgrades itself.
  await setupCheckpointer(pool);
  console.log("[db] migrations applied");
} finally {
  await pool.end();
}
