import type { ChatEvent } from "@pla/shared";
import { randomUUID } from "node:crypto";

/**
 * Answers that run apart from the connection that asked for them.
 *
 * Without this, a dropped connection (a train tunnel, a phone that went to sleep) cancelled the answer and the
 * money spent so far was lost. Now the answer goes on in the background and its events are kept, numbered, so
 * that a client can come back and ask for everything after the last number it saw.
 *
 * Kept in this process's memory: one API process is enough for this service, and an answer lasts minutes.
 * With several processes, a reconnect would have to reach the same one (sticky sessions), or the events
 * would have to go through a shared log such as Redis Streams.
 */
export interface RunEvent {
  /** 1 for the first event of a run. */
  seq: number;
  event: ChatEvent;
}

export interface RunRegistryOptions {
  /**
   * How long an answer for a visitor goes on with nobody listening, waiting for a reconnect, before it is
   * cancelled. Visitors who leave rarely come back, and every minute costs money. Answers for an account go
   * on until they end: the answer is stored and is there when the user comes back.
   */
  graceMs?: number;
  /** How long the events of a finished run stay, for a client that reconnects just after the end. */
  keepFinishedMs?: number;
}

export interface RunRegistry {
  /** Starts consuming `produce` at once. `onEnd` is called once when the run ends, however it ends. */
  start(
    owner: string,
    keepAlive: boolean,
    produce: (signal: AbortSignal) => AsyncIterable<ChatEvent>,
    onEnd?: () => void,
  ): string;
  /**
   * The events after `after`, then new ones as they arrive, until the run ends or `signal` aborts. Undefined
   * for an unknown run or one of somebody else.
   */
  follow(owner: string, runId: string, after: number, signal: AbortSignal): AsyncIterable<RunEvent> | undefined;
  exists(owner: string, runId: string): boolean;
  /** The latest run of this conversation that is still kept, e.g. after a reload. */
  active(owner: string, conversationId: string): string | undefined;
  /** Returns false for an unknown run or one of somebody else. */
  cancel(owner: string, runId: string): boolean;
  /** Runs not yet finished. */
  running(): number;
}

interface Run {
  id: string;
  owner: string;
  keepAlive: boolean;
  startedAt: number;
  conversationId?: string;
  events: ChatEvent[];
  finished: boolean;
  controller: AbortController;
  listeners: number;
  waiting: Set<() => void>;
  grace?: ReturnType<typeof setTimeout>;
}

export function createRunRegistry({ graceMs = 30_000, keepFinishedMs = 5 * 60_000 }: RunRegistryOptions = {}): RunRegistry {
  const runs = new Map<string, Run>();

  const wake = (run: Run) => {
    for (const resolve of run.waiting) resolve();
    run.waiting.clear();
  };
  const stopGrace = (run: Run) => {
    clearTimeout(run.grace);
    run.grace = undefined;
  };

  function owned(owner: string, runId: string): Run | undefined {
    const run = runs.get(runId);
    return run?.owner === owner ? run : undefined;
  }

  async function* follow(run: Run, after: number, signal: AbortSignal): AsyncGenerator<RunEvent> {
    run.listeners++;
    stopGrace(run);
    const stop = () => wake(run);
    signal.addEventListener("abort", stop);
    try {
      let next = Math.max(0, after);
      for (;;) {
        while (next < run.events.length) {
          next++;
          yield { seq: next, event: run.events[next - 1]! };
        }
        if (run.finished || signal.aborted) return;
        await new Promise<void>((resolve) => run.waiting.add(resolve));
      }
    } finally {
      signal.removeEventListener("abort", stop);
      run.listeners--;
      if (run.listeners === 0 && !run.finished && !run.keepAlive) {
        run.grace = setTimeout(() => run.controller.abort(), graceMs);
        run.grace.unref?.();
      }
    }
  }

  return {
    start(owner, keepAlive, produce, onEnd) {
      const run: Run = {
        id: randomUUID(),
        owner,
        keepAlive,
        startedAt: Date.now(),
        events: [],
        finished: false,
        controller: new AbortController(),
        listeners: 0,
        waiting: new Set(),
      };
      runs.set(run.id, run);
      void (async () => {
        try {
          for await (const event of produce(run.controller.signal)) {
            if (event.type === "start") run.conversationId = event.conversationId;
            run.events.push(event);
            wake(run);
          }
        } catch (err) {
          // The chat service reports failures as events; this is only a safety net.
          console.error("[runs] run failed:", err instanceof Error ? err.name : typeof err);
        } finally {
          run.finished = true;
          stopGrace(run);
          wake(run);
          onEnd?.();
          setTimeout(() => runs.delete(run.id), keepFinishedMs).unref?.();
        }
      })();
      return run.id;
    },

    follow(owner, runId, after, signal) {
      const run = owned(owner, runId);
      return run && follow(run, after, signal);
    },

    exists: (owner, runId) => Boolean(owned(owner, runId)),

    active(owner, conversationId) {
      let latest: Run | undefined;
      for (const run of runs.values()) {
        if (run.owner === owner && run.conversationId === conversationId && (!latest || run.startedAt >= latest.startedAt)) {
          latest = run;
        }
      }
      return latest?.id;
    },

    cancel(owner, runId) {
      const run = owned(owner, runId);
      if (!run) return false;
      run.controller.abort();
      return true;
    },

    running: () => [...runs.values()].filter((r) => !r.finished).length,
  };
}
