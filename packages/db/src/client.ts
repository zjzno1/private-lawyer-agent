import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

/** 在连接池之上创建 Drizzle 客户端。 */
export function createDatabase(pool: pg.Pool): Database {
  return drizzle(pool, { schema });
}

/** 执行尚未应用的迁移。可以重复执行。 */
export async function migrateDatabase(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
}
