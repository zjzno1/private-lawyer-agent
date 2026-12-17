import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import type pg from "pg";

/**
 * 每一步之后保存 Agent 的状态，存放在 `checkpoints`、`checkpoint_blobs` 和 `checkpoint_writes` 三张表中。
 * 与其他功能共用连接池。
 */
export function createCheckpointer(pool: pg.Pool): PostgresSaver {
  return new PostgresSaver(pool);
}

/** 创建所需的表。可以重复执行；属于数据库迁移的一部分。 */
export async function setupCheckpointer(pool: pg.Pool): Promise<void> {
  await createCheckpointer(pool).setup();
}

const TABLES = ["checkpoint_writes", "checkpoint_blobs", "checkpoints"] as const;

/**
 * 删除不可能再恢复的步骤：问题已经有了回答，或者对话已被删除。thread id 的格式是 "<对话 id>:<第几轮>@<Agent
 * 版本>"。返回删除的数量。
 */
export async function removeStaleCheckpoints(pool: pg.Pool): Promise<number> {
  const stale = `
    SELECT DISTINCT thread_id FROM checkpoints c
    WHERE NOT EXISTS (
      SELECT 1 FROM conversation_turns t
      WHERE t.answer IS NULL AND t.conversation_id::text || ':' || t.position = split_part(c.thread_id, '@', 1)
    )`;
  // 事务必须使用同一个连接，所以从连接池中单独取出一个。
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ thread_id: string }>(stale);
    const ids = rows.map((r) => r.thread_id);
    if (ids.length > 0) {
      for (const table of TABLES) await client.query(`DELETE FROM ${table} WHERE thread_id = ANY($1)`, [ids]);
    }
    await client.query("COMMIT");
    return ids.length;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
