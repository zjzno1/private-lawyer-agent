import type { Bucket, RateLimitStore } from "@pla/db";
import type { ApiError } from "@pla/shared";

export interface RateLimits {
  ipPerHour: number;
  ipPerDay: number;
  /** All visitors together. */
  dailyTotal: number;
}

/** Answers running at the same time. Kept in memory: they end when the process ends anyway. */
const CONCURRENT_PER_VISITOR = 1;
const CONCURRENT_PER_ADDRESS = 3;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Days start at midnight in China, so that "today" means the same to the operator and the visitors. */
const CHINA_OFFSET = 8 * HOUR;

export type Admission =
  | { ok: true; /** Call when the answer has ended. Calling it again does nothing. */ release: () => void }
  | { ok: false; error: ApiError; retryAfterSeconds: number };

export interface RateLimiter {
  /** Decides whether a question from this address and visitor may be answered now. */
  admit(address: string, owner: string): Promise<Admission>;
  /** Deletes counters that can no longer matter. */
  removeOld(): Promise<number>;
}

const startOf = (now: number, size: number, offset = 0) =>
  new Date(Math.floor((now + offset) / size) * size - offset);

export function createRateLimiter(store: RateLimitStore, limits: RateLimits, clock = () => Date.now()): RateLimiter {
  const running = new Map<string, number>();

  /** Reserves a place in every group, or in none. */
  function hold(groups: [key: string, max: number][]): (() => void) | undefined {
    if (groups.some(([key, max]) => (running.get(key) ?? 0) >= max)) return undefined;
    for (const [key] of groups) running.set(key, (running.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const [key] of groups) {
        const left = running.get(key)! - 1;
        if (left > 0) running.set(key, left);
        else running.delete(key);
      }
    };
  }

  return {
    async admit(address, owner) {
      // Checked before the database, so that a burst of parallel requests is turned away cheaply.
      const release = hold([
        [`visitor:${owner}`, CONCURRENT_PER_VISITOR],
        [`address:${address}`, CONCURRENT_PER_ADDRESS],
      ]);
      if (!release) return { ok: false, error: BUSY, retryAfterSeconds: 10 };

      const now = clock();
      const hour = startOf(now, HOUR);
      const day = startOf(now, DAY, CHINA_OFFSET);
      // Always in this order: the shared total is locked last and for the shortest time.
      const buckets: (Bucket & { size: number })[] = [
        { key: `address:${address}:hour`, windowStart: hour, limit: limits.ipPerHour, size: HOUR },
        { key: `address:${address}:day`, windowStart: day, limit: limits.ipPerDay, size: DAY },
        { key: "total:day", windowStart: day, limit: limits.dailyTotal, size: DAY },
      ];
      let full: number;
      try {
        full = await store.take(buckets);
      } catch (err) {
        release();
        throw err;
      }
      if (full < 0) return { ok: true, release };

      release();
      const bucket = buckets[full]!;
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.windowStart.getTime() + bucket.size - now) / 1000));
      if (bucket.key === "total:day") {
        console.warn("[rate-limit] daily total reached", JSON.stringify({ limit: limits.dailyTotal }));
        return { ok: false, error: DAILY_TOTAL, retryAfterSeconds };
      }
      const message =
        bucket.size === HOUR
          ? `提问太频繁，请 ${Math.ceil(retryAfterSeconds / 60)} 分钟后再试。`
          : "今天的提问次数已用完，请明天再试。";
      return { ok: false, error: { code: "rate_limited", message }, retryAfterSeconds };
    },

    removeOld: () => store.removeOld(new Date(clock() - 2 * DAY)),
  };
}

const BUSY: ApiError = { code: "rate_limited", message: "上一个问题还在回答中，请等它结束或停止后再问。" };
const DAILY_TOTAL: ApiError = { code: "rate_limited", message: "今天的服务量已满，请明天再试。" };
