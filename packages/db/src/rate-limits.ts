import { lt, sql } from "drizzle-orm";
import type { Database } from "./client";
import { rateLimitCounters } from "./schema";

export interface Bucket {
  key: string;
  windowStart: Date;
  limit: number;
}

export interface RateLimitStore {
  /**
   * Counts one request in every bucket, or in none if any of them is full. Returns the index of the
   * first full bucket, or -1. Buckets are locked in the order given, so always pass them in the same order.
   */
  take(buckets: Bucket[]): Promise<number>;
  /** Deletes counters of windows that started before `before`. */
  removeOld(before: Date): Promise<number>;
}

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
            // The row lock makes concurrent requests wait, and the condition is checked again after the wait.
            const counted = await tx
              .insert(rateLimitCounters)
              .values({ key, windowStart, count: 1 })
              .onConflictDoUpdate({
                target: [rateLimitCounters.key, rateLimitCounters.windowStart],
                set: { count: sql`${rateLimitCounters.count} + 1` },
                setWhere: sql`${rateLimitCounters.count} < ${limit}`,
              })
              .returning({ count: rateLimitCounters.count });
            // Throwing rolls back the buckets already counted, so a rejected request costs nothing.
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
