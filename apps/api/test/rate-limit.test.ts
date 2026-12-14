import type { Bucket, RateLimitStore } from "@pla/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addressKey } from "../src/routes/client-address";
import { createRateLimiter, type Admission } from "../src/services/rate-limit";

/** Behaves like the PostgreSQL store; that one has its own tests. */
function memoryStore(): RateLimitStore & { counts: Map<string, number> } {
  const counts = new Map<string, number>();
  const id = (b: Bucket) => `${b.key}@${b.windowStart.toISOString()}`;
  return {
    counts,
    async take(buckets) {
      const full = buckets.findIndex((b) => (counts.get(id(b)) ?? 0) >= b.limit);
      if (full < 0) for (const b of buckets) counts.set(id(b), (counts.get(id(b)) ?? 0) + 1);
      return full;
    },
    removeOld: async () => 0,
  };
}

const LIMITS = { ipPerHour: 2, ipPerDay: 3, dailyTotal: 4 };

function setup(start = "2026-12-14T02:45:00Z", store: RateLimitStore = memoryStore()) {
  let now = Date.parse(start);
  const limiter = createRateLimiter(store, LIMITS, () => now);
  return {
    limiter,
    at: (time: string) => void (now = Date.parse(time)),
    /** Admits and ends the answer at once, as if it had finished. */
    ask: async (address = "1.1.1.1", owner = "o"): Promise<Admission> => {
      const admission = await limiter.admit(address, owner);
      if (admission.ok) admission.release();
      return admission;
    },
  };
}

describe("rate limiter", () => {
  afterEach(() => vi.restoreAllMocks());

  it("limits an address per hour, and says when to come back", async () => {
    const { ask, at } = setup();
    expect((await ask()).ok).toBe(true);
    expect((await ask()).ok).toBe(true);
    expect(await ask()).toEqual({
      ok: false,
      retryAfterSeconds: 15 * 60,
      error: { code: "rate_limited", message: "提问太频繁，请 15 分钟后再试。" },
    });
    expect((await ask("2.2.2.2")).ok).toBe(true);
    at("2026-12-14T03:00:00Z");
    expect((await ask()).ok).toBe(true);
  });

  it("starts a new day at midnight in China", async () => {
    // 23:30 in China; the hourly limit is never reached because the hours differ.
    const { ask, at } = setup("2026-12-14T12:30:00Z");
    for (const hour of ["12", "13", "14"]) {
      at(`2026-12-14T${hour}:30:00Z`);
      expect((await ask()).ok).toBe(true);
    }
    at("2026-12-14T15:59:30Z");
    expect(await ask()).toMatchObject({ ok: false, retryAfterSeconds: 30, error: { message: "今天的提问次数已用完，请明天再试。" } });
    at("2026-12-14T16:00:00Z");
    expect((await ask()).ok).toBe(true);
  });

  it("caps the total of all addresses per day", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ask } = setup();
    for (const address of ["1.0.0.1", "1.0.0.2", "1.0.0.3", "1.0.0.4"]) expect((await ask(address)).ok).toBe(true);
    expect(await ask("1.0.0.5")).toMatchObject({ ok: false, error: { message: "今天的服务量已满，请明天再试。" } });
    expect(warn).toHaveBeenCalledOnce();
  });

  it("allows one running answer per visitor and three per address", async () => {
    const { limiter } = createRateLimiterWithRoom();
    const first = await limiter.admit("1.1.1.1", "a");
    expect(await limiter.admit("1.1.1.1", "a")).toMatchObject({ ok: false, error: { message: expect.stringContaining("还在回答中") } });
    expect((await limiter.admit("1.1.1.1", "b")).ok).toBe(true);
    expect((await limiter.admit("1.1.1.1", "c")).ok).toBe(true);
    expect((await limiter.admit("1.1.1.1", "d")).ok).toBe(false);
    expect((await limiter.admit("2.2.2.2", "d")).ok).toBe(true);

    if (!first.ok) throw new Error("expected admission");
    first.release();
    first.release(); // A second call must not free somebody else's place.
    expect((await limiter.admit("1.1.1.1", "a")).ok).toBe(true);
    expect((await limiter.admit("1.1.1.1", "e")).ok).toBe(false);
  });

  it("frees the place again when a request is turned away or the database fails", async () => {
    const store = memoryStore();
    const { limiter } = setup(undefined, store);
    await setup(undefined, store).ask();
    await setup(undefined, store).ask();
    expect((await limiter.admit("1.1.1.1", "o")).ok).toBe(false);

    const failing = { take: vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue(-1), removeOld: async () => 0 };
    const other = createRateLimiter(failing, LIMITS);
    await expect(other.admit("1.1.1.1", "o")).rejects.toThrow("down");
    expect((await other.admit("1.1.1.1", "o")).ok).toBe(true);
  });

  it("deletes counters older than two days", async () => {
    const removeOld = vi.fn(async () => 3);
    const limiter = createRateLimiter({ take: async () => -1, removeOld }, LIMITS, () => Date.parse("2026-12-14T00:00:00Z"));
    expect(await limiter.removeOld()).toBe(3);
    expect(removeOld).toHaveBeenCalledWith(new Date("2026-12-12T00:00:00Z"));
  });
});

function createRateLimiterWithRoom() {
  return { limiter: createRateLimiter(memoryStore(), { ipPerHour: 99, ipPerDay: 99, dailyTotal: 99 }) };
}

describe("addressKey", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:0db8:0001:0002::9", "2001:db8:1:2::/64"],
    ["2001:db8::", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
    ["64:ff9b::203.0.113.7", "64:ff9b:0:0::/64"],
    ["not an address", "unknown"],
    ["", "unknown"],
    [undefined, "unknown"],
  ])("%s → %s", (raw, key) => {
    expect(addressKey(raw)).toBe(key);
  });
});
