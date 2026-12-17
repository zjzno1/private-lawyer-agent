import type { NodeSpan, RunOutcome } from "@pla/shared";
import { asc, gte, lt } from "drizzle-orm";
import type { Database } from "./client";
import { agentRuns } from "./schema";

/** 一次 Agent 运行的记录，用于分析费用、耗时和错误。不含问题和回答。 */
export interface RunRecord {
  conversationId: string | null;
  agentVersion: string;
  outcome: RunOutcome;
  errorCode: string | null;
  latencyMs: number;
  llmCalls: number;
  attempts: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  costUsd: number | null;
  spans: NodeSpan[];
}

export interface StoredRun extends RunRecord {
  id: string;
  createdAt: Date;
}

export interface RunStore {
  record(run: RunRecord): Promise<void>;
  /** 在 `since` 当时及之后开始的运行，最早的在前。 */
  list(since: Date): Promise<StoredRun[]>;
  /** 删除在 `before` 之前开始的运行。返回删除的数量。 */
  removeOld(before: Date): Promise<number>;
}

export function createRunStore(db: Database): RunStore {
  return {
    async record(run) {
      try {
        await db.insert(agentRuns).values(run);
      } catch (err) {
        // 运行期间对话被删除了。这次运行仍要统计，只是不再关联对话。
        if (run.conversationId === null || !isForeignKeyViolation(err)) throw err;
        await db.insert(agentRuns).values({ ...run, conversationId: null });
      }
    },

    async list(since) {
      return db.select().from(agentRuns).where(gte(agentRuns.createdAt, since)).orderBy(asc(agentRuns.createdAt));
    },

    async removeOld(before) {
      const { rowCount } = await db.delete(agentRuns).where(lt(agentRuns.createdAt, before));
      return rowCount ?? 0;
    },
  };
}

/** Drizzle 会包装驱动的错误，所以沿着 cause 逐层查找；PostgreSQL 用 23503 表示引用的行不存在。 */
function isForeignKeyViolation(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    if ((e as { code?: unknown }).code === "23503") return true;
  }
  return false;
}
