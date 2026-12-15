import type pg from "pg";
import { setupCheckpointer } from "./checkpoints";
import { createDatabase, migrateDatabase } from "./client";

/** Everything a fresh database needs before the API starts. Safe to run repeatedly. */
export async function applyMigrations(pool: pg.Pool): Promise<void> {
  await migrateDatabase(createDatabase(pool));
  // The agent's saved steps live in tables the checkpointer library creates and upgrades itself.
  await setupCheckpointer(pool);
}
