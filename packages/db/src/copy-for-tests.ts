import pg from "pg";
import { applyMigrations } from "./migrations";

/**
 * Creates "<database>_e2e" as a copy of the configured database, statutes and search index included, so that
 * browser tests never write conversations or run records into the database people use. An existing copy is
 * kept unless --fresh is given, and brought up to the current schema either way: a copy made before a new
 * migration would otherwise lack its tables. Prints the copy's connection string.
 *
 *   pnpm --filter @pla/db copy-for-tests [--fresh]
 */
const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is not set");
const url = new URL(source);
const name = url.pathname.slice(1);
const copy = `${name}_e2e`;
if (!/^\w+$/.test(name)) throw new Error(`Unexpected database name: ${name}`);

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
      // PostgreSQL copies a database only while nobody else is connected to it.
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
    // Left by earlier runs. Several within the hour would otherwise use up the login attempts.
    await pool.query("DELETE FROM rate_limit_counters");
  } finally {
    await pool.end();
  }
  console.log(url.toString());
} finally {
  await admin.end();
}
