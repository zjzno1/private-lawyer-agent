import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import type pg from "pg";

/**
 * Saves the agent's state after every step, in the tables `checkpoints`, `checkpoint_blobs` and
 * `checkpoint_writes`. Shares the pool with everything else.
 */
export function createCheckpointer(pool: pg.Pool): PostgresSaver {
  return new PostgresSaver(pool);
}

/** Creates the tables. Safe to run again; part of the migration. */
export async function setupCheckpointer(pool: pg.Pool): Promise<void> {
  await createCheckpointer(pool).setup();
}

const TABLES = ["checkpoint_writes", "checkpoint_blobs", "checkpoints"] as const;

/**
 * Deletes saved steps that can no longer be resumed: their question was answered, or the conversation is
 * gone. A thread id is "<conversation id>:<position>@<agent version>". Returns the number of threads removed.
 */
export async function removeStaleCheckpoints(pool: pg.Pool): Promise<number> {
  const stale = `
    SELECT DISTINCT thread_id FROM checkpoints c
    WHERE NOT EXISTS (
      SELECT 1 FROM conversation_turns t
      WHERE t.answer IS NULL AND t.conversation_id::text || ':' || t.position = split_part(c.thread_id, '@', 1)
    )`;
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
