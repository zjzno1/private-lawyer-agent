import type { NodeSpan, RunOutcome } from "@pla/shared";
import { asc, gte, lt } from "drizzle-orm";
import type { Database } from "./client";
import { agentRuns } from "./schema";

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
  /** Runs started at or after `since`, oldest first. */
  list(since: Date): Promise<StoredRun[]>;
  /** Deletes runs started before `before`. Returns the number deleted. */
  removeOld(before: Date): Promise<number>;
}

export function createRunStore(db: Database): RunStore {
  return {
    async record(run) {
      try {
        await db.insert(agentRuns).values(run);
      } catch (err) {
        // The conversation was deleted while the run was going on. The run still counts.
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

/** Drizzle wraps the driver error; PostgreSQL reports a missing referenced row as 23503. */
function isForeignKeyViolation(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    if ((e as { code?: unknown }).code === "23503") return true;
  }
  return false;
}
