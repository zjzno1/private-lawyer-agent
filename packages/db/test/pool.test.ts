import { afterAll, describe, expect, it } from "vitest";
import { createPool, pingDatabase } from "../src/pool";

describe("pingDatabase (unreachable database)", () => {
  // Port 1 is reserved and nothing listens there, so the connection fails fast.
  const pool = createPool({ connectionString: "postgres://x:y@127.0.0.1:1/none" });
  afterAll(() => pool.end());

  it("returns false instead of throwing", async () => {
    expect(await pingDatabase(pool, 1_000)).toBe(false);
  });
});

describe.runIf(process.env.DATABASE_URL)("pingDatabase (integration)", () => {
  const pool = createPool({ connectionString: process.env.DATABASE_URL! });
  afterAll(() => pool.end());

  it("returns true against the running database", async () => {
    expect(await pingDatabase(pool)).toBe(true);
  });

  it("has the pgvector extension available", async () => {
    const { rows } = await pool.query<{ name: string }>(
      "SELECT name FROM pg_available_extensions WHERE name = 'vector'",
    );
    expect(rows).toHaveLength(1);
  });
});
