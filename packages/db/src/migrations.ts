import type pg from "pg";
import { setupCheckpointer } from "./checkpoints";
import { createDatabase, migrateDatabase } from "./client";

/** 新数据库在 API 启动前需要的全部准备。可以重复执行。 */
export async function applyMigrations(pool: pg.Pool): Promise<void> {
  await migrateDatabase(createDatabase(pool));
  // Agent 保存的步骤放在由 checkpointer 库自行创建和升级的表中。
  await setupCheckpointer(pool);
}
