import type { ChatEvent } from "@pla/shared";
import { randomUUID } from "node:crypto";

/**
 * 让回答脱离发起它的连接独立运行。
 * 如果没有它，连接一断开（火车进隧道、手机休眠），回答就被取消，已经花的钱也白费了。现在回答在后台继续，
 * 事件按编号保存，客户端可以回来，取得它最后看到的编号之后的全部内容。
 * 保存在本进程的内存中：这个服务一个 API 进程就够了，而且一次回答只有几分钟。如果有多个进程，
 * 重新连接时必须到达同一个进程（粘性会话），或者让事件经过 Redis Streams 之类的共享日志。
 */
export interface RunEvent {
  /** 一次运行的第一个事件编号为 1。 */
  seq: number;
  event: ChatEvent;
}

export interface RunRegistryOptions {
  /**
   * 没有人监听时，访客的回答还会继续多久，等待重新连接，之后就会取消。离开的访客很少回来，而每一分钟都要花钱。
   * 登录用户的回答会一直进行到结束：回答会保存下来，用户回来就能看到。
   */
  graceMs?: number;
  /** 运行结束后事件保留多久，供刚好在结束后重新连接的客户端使用。 */
  keepFinishedMs?: number;
}

export interface RunRegistry {
  /** 立即开始消费 `produce`。无论以什么方式结束，`onEnd` 都只调用一次。 */
  start(
    owner: string,
    keepAlive: boolean,
    produce: (signal: AbortSignal) => AsyncIterable<ChatEvent>,
    onEnd?: () => void,
  ): string;
  /**
   * 先返回编号在 `after` 之后的事件，再实时返回新事件，直到运行结束或 `signal` 中止。
   * 运行不存在或属于别人时返回 undefined。
   */
  follow(owner: string, runId: string, after: number, signal: AbortSignal): AsyncIterable<RunEvent> | undefined;
  exists(owner: string, runId: string): boolean;
  /** 该对话仍保留着的最近一次运行，例如刷新页面之后查询。 */
  active(owner: string, conversationId: string): string | undefined;
  /** 运行不存在或属于别人时返回 false。 */
  cancel(owner: string, runId: string): boolean;
  /** 尚未结束的运行数量。 */
  running(): number;
}

/** 一次运行的内部状态。events 保存全部事件，waiting 是正在等待新事件的监听者。 */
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

/** 创建运行登记表。 */
export function createRunRegistry({ graceMs = 30_000, keepFinishedMs = 5 * 60_000 }: RunRegistryOptions = {}): RunRegistry {
  const runs = new Map<string, Run>();

  // 唤醒所有等待者，让它们检查有没有新事件。
  const wake = (run: Run) => {
    for (const resolve of run.waiting) resolve();
    run.waiting.clear();
  };
  // 有人重新连接，或运行已结束：不再需要倒计时取消。
  const stopGrace = (run: Run) => {
    clearTimeout(run.grace);
    run.grace = undefined;
  };

  /** 取出运行，并检查是否属于该用户。 */
  function owned(owner: string, runId: string): Run | undefined {
    const run = runs.get(runId);
    return run?.owner === owner ? run : undefined;
  }

  /** 跟随一次运行：先补发错过的事件，再等待新事件。多个监听者互不影响，各自记录进度。 */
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
        // 已经发完现有事件，并且不会再有新的。
        if (run.finished || signal.aborted) return;
        await new Promise<void>((resolve) => run.waiting.add(resolve));
      }
    } finally {
      signal.removeEventListener("abort", stop);
      run.listeners--;
      // 最后一个监听者离开：访客的运行开始倒计时，到时间仍没有人回来就取消。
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
      // 不等待它：运行在后台进行，start 立即返回 id。
      void (async () => {
        try {
          for await (const event of produce(run.controller.signal)) {
            if (event.type === "start") run.conversationId = event.conversationId;
            run.events.push(event);
            wake(run);
          }
        } catch (err) {
          // 聊天服务以事件的形式报告失败；这里只是最后一道保险。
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
