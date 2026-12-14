import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRateLimitStore, type RateLimitStore } from "../src/index";
import { createTestDatabase, hasDatabase, type TestDatabase } from "./test-database";

const T0 = new Date("2026-12-14T02:00:00Z");
const T1 = new Date("2026-12-14T03:00:00Z");

describe.skipIf(!hasDatabase)("rate limit store", () => {
  let test: TestDatabase;
  let store: RateLimitStore;
  beforeAll(async () => {
    test = await createTestDatabase();
    store = createRateLimitStore(test.db);
  });
  afterAll(() => test.drop());

  const count = async (key: string) =>
    (await test.pool.query("SELECT coalesce(sum(count), 0)::int AS n FROM rate_limit_counters WHERE key = $1", [key]))
      .rows[0].n as number;

  it("lets requests through up to the limit, and starts again in the next window", async () => {
    const take = (windowStart: Date) => store.take([{ key: "a", windowStart, limit: 2 }]);
    expect([await take(T0), await take(T0), await take(T0)]).toEqual([-1, -1, 0]);
    expect(await count("a")).toBe(2);
    expect(await take(T1)).toBe(-1);
  });

  it("counts a request in no bucket if one of them is full", async () => {
    await store.take([{ key: "full", windowStart: T0, limit: 1 }]);
    const result = await store.take([
      { key: "b", windowStart: T0, limit: 5 },
      { key: "full", windowStart: T0, limit: 1 },
    ]);
    expect(result).toBe(1);
    expect(await count("b")).toBe(0);
  });

  it("never lets more requests through than the limit, even all at once", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        store.take([
          { key: "c", windowStart: T0, limit: 5 },
          { key: "shared", windowStart: T0, limit: 100 },
        ]),
      ),
    );
    expect(results.filter((r) => r === -1)).toHaveLength(5);
    expect(await count("c")).toBe(5);
    expect(await count("shared")).toBe(5);
  });

  it("deletes only old windows", async () => {
    await store.take([{ key: "d", windowStart: T1, limit: 9 }]);
    const removed = await store.removeOld(T1);
    expect(removed).toBeGreaterThan(0);
    expect((await test.pool.query("SELECT 1 FROM rate_limit_counters WHERE window_start < $1", [T1])).rows).toEqual([]);
    expect(await count("d")).toBe(1);
  });
});
