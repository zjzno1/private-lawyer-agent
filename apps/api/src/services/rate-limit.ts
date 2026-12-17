import type { Bucket, RateLimitStore } from "@pla/db";
import type { ApiError } from "@pla/shared";

export interface RateLimits {
  ipPerHour: number;
  ipPerDay: number;
  /** 所有访客合计。 */
  dailyTotal: number;
}

/** 同时进行的回答数量。保存在内存中：进程结束时，这些回答也会结束。 */
const CONCURRENT_PER_VISITOR = 1;
const CONCURRENT_PER_ADDRESS = 3;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** 以中国的零点作为一天的开始，这样运营者和访客对“今天”的理解一致。 */
const CHINA_OFFSET = 8 * HOUR;

/** 准入结果：允许时返回 release，拒绝时返回原因和等待时间。 */
export type Admission =
  | { ok: true; /** 回答结束时调用，重复调用没有影响。 */ release: () => void }
  | { ok: false; error: ApiError; retryAfterSeconds: number };

export interface RateLimiter {
  /** 决定现在能否回答来自这个地址和访客的问题。 */
  admit(address: string, owner: string): Promise<Admission>;
  /** 删除不再有用的计数。 */
  removeOld(): Promise<number>;
}

// 计算 now 所在时间窗口的起点。
const startOf = (now: number, size: number, offset = 0) =>
  new Date(Math.floor((now + offset) / size) * size - offset);

/** 提问限流：先检查并发数量（内存），再检查次数（数据库）。 */
export function createRateLimiter(store: RateLimitStore, limits: RateLimits, clock = () => Date.now()): RateLimiter {
  const running = new Map<string, number>();

  /** 在每个分组中都占用一个名额，有一个满了就全都不占用。 */
  function hold(groups: [key: string, max: number][]): (() => void) | undefined {
    if (groups.some(([key, max]) => (running.get(key) ?? 0) >= max)) return undefined;
    for (const [key] of groups) running.set(key, (running.get(key) ?? 0) + 1);
    // 用标志保证只释放一次，重复调用不会多减。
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
      // 在访问数据库之前检查，这样突发的并行请求能以很低的成本被拒绝。
      const release = hold([
        [`visitor:${owner}`, CONCURRENT_PER_VISITOR],
        [`address:${address}`, CONCURRENT_PER_ADDRESS],
      ]);
      if (!release) return { ok: false, error: BUSY, retryAfterSeconds: 10 };

      const now = clock();
      const hour = startOf(now, HOUR);
      const day = startOf(now, DAY, CHINA_OFFSET);
      // 始终按这个顺序：共享的总量最后加锁，占用锁的时间最短。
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

      // 被拒绝了，立即归还并发名额。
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
