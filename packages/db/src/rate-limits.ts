// 固定时间窗口的限流计数。计数放在数据库中，重启或多个进程同时运行也不会丢失。
import { lt, sql } from "drizzle-orm";
import type { Database } from "./client";
import { rateLimitCounters } from "./schema";

/** 一个计数桶：谁（key）、哪个时间窗口、最多几次。 */
export interface Bucket {
  key: string;
  windowStart: Date;
  limit: number;
}

export interface RateLimitStore {
  /**
   * 在每个桶中各计一次；只要有一个满了，就全都不计。返回第一个满了的桶的序号，都没满时返回 -1。
   * 桶按传入的顺序加锁，所以每次都要用同样的顺序，避免死锁。
   */
  take(buckets: Bucket[]): Promise<number>;
  /** 删除在 `before` 之前开始的窗口的计数。 */
  removeOld(before: Date): Promise<number>;
}

/** 内部使用的异常，用来中断并回滚事务。 */
class BucketFull extends Error {
  constructor(readonly index: number) {
    super("bucket full");
  }
}

export function createRateLimitStore(db: Database): RateLimitStore {
  return {
    async take(buckets) {
      try {
        await db.transaction(async (tx) => {
          for (const [index, { key, windowStart, limit }] of buckets.entries()) {
            // 行锁会让并发请求排队等待，等待结束后再次检查条件。
            const counted = await tx
              .insert(rateLimitCounters)
              .values({ key, windowStart, count: 1 })
              .onConflictDoUpdate({
                target: [rateLimitCounters.key, rateLimitCounters.windowStart],
                set: { count: sql`${rateLimitCounters.count} + 1` },
                setWhere: sql`${rateLimitCounters.count} < ${limit}`,
              })
              .returning({ count: rateLimitCounters.count });
            // 抛出异常会回滚已经计数的桶，所以被拒绝的请求不消耗次数。
            if (counted.length === 0) throw new BucketFull(index);
          }
        });
        return -1;
      } catch (err) {
        if (err instanceof BucketFull) return err.index;
        throw err;
      }
    },

    async removeOld(before) {
      const { rowCount } = await db.delete(rateLimitCounters).where(lt(rateLimitCounters.windowStart, before));
      return rowCount ?? 0;
    },
  };
}
