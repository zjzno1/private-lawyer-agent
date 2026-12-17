import pg from "pg";

export interface PoolOptions {
  connectionString: string;
  /** 本进程同时持有的最大连接数。 */
  max?: number;
}

/**
 * 每个进程一个连接池。Drizzle 和 LangGraph 的 Postgres checkpointer 都基于 `pg`，所以共用这个连接池，
 * 不各自建立连接。
 */
export function createPool({ connectionString, max = 10 }: PoolOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  // 没有监听器的话，空闲连接出错（例如数据库重启）会让整个进程崩溃。
  pool.on("error", (err) => {
    console.error("[db] idle client error:", err.message);
  });
  return pool;
}

/** 就绪检查：数据库在时限内响应 `SELECT 1` 时返回 true。 */
export async function pingDatabase(pool: pg.Pool, timeoutMs = 2_000): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const query = pool.query("SELECT 1");
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("db ping timeout")), timeoutMs);
    });
    // 谁先完成就用谁的结果：查询成功或超时。
    await Promise.race([query, timeout]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
