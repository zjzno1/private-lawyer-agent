import pg from "pg";
import { applyMigrations } from "./migrations";

/**
 * 把配置的数据库复制为 "<数据库名>_e2e"，包含法条和检索索引，
 * 这样浏览器测试就不会把对话或运行记录写进正在使用的数据库。已有的副本会保留，除非指定 --fresh；
 * 两种情况都会更新到最新的表结构，否则在新迁移之前创建的副本会缺少表。最后输出副本的连接字符串。
 *   pnpm --filter @pla/db copy-for-tests [--fresh]
 */
const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is not set");
const url = new URL(source);
const name = url.pathname.slice(1);
const copy = `${name}_e2e`;
// 数据库名无法作为 SQL 参数传递，只能拼接，所以先限制字符，防止注入。
if (!/^\w+$/.test(name)) throw new Error(`Unexpected database name: ${name}`);

// 不能在要复制的数据库内部执行复制，所以连接到 postgres 库。
const admin = new pg.Client({ connectionString: Object.assign(new URL(source), { pathname: "/postgres" }).toString() });
await admin.connect();
try {
  const { rowCount } = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [copy]);
  const fresh = process.argv.includes("--fresh");
  if (rowCount && fresh) await admin.query(`DROP DATABASE "${copy}" WITH (FORCE)`);
  if (!rowCount || fresh) {
    try {
      await admin.query(`CREATE DATABASE "${copy}" TEMPLATE "${name}"`);
    } catch (err) {
      // PostgreSQL 只有在没有其他连接时才能复制数据库。
      if (err instanceof Error && "code" in err && err.code === "55006") {
        throw new Error(`"${name}" is in use. Stop the API, the MCP server and other clients, then try again.`, { cause: err });
      }
      throw err;
    }
    console.error(`[db] created ${copy} from ${name}`);
  }
  url.pathname = `/${copy}`;
  const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
  try {
    await applyMigrations(pool);
    // 清掉之前测试留下的计数，否则一小时内多次运行会用完登录次数。
    await pool.query("DELETE FROM rate_limit_counters");
  } finally {
    await pool.end();
  }
  console.log(url.toString());
} finally {
  await admin.end();
}
