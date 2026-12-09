import pg from "pg";

export interface PoolOptions {
  connectionString: string;
  /** Upper bound on concurrent connections held by this process. */
  max?: number;
}

/**
 * One pool per process. Drizzle and the LangGraph Postgres checkpointer are both built on `pg`,
 * so they share this pool instead of opening their own connections.
 */
export function createPool({ connectionString, max = 10 }: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  // Without a listener, an error on an idle client (e.g. DB restart) crashes the process.
  pool.on("error", (err) => {
    console.error("[db] idle client error:", err.message);
  });
  return pool;
}

/** Readiness probe: true if the database answers `SELECT 1` within the timeout. */
export async function pingDatabase(pool: pg.Pool, timeoutMs = 2_000): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const query = pool.query("SELECT 1");
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("db ping timeout")), timeoutMs);
    });
    await Promise.race([query, timeout]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
