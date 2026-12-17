"use client";

import type { Answer, ApiError, ChatBody, ChatEvent, ConversationTurn, Step } from "@pla/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { getApiKey } from "./api-key";
import {
  cancelRun,
  ChatRequestError,
  findActiveRun,
  getConversation,
  resumeRun,
  streamChat,
  type StreamedEvent,
} from "./chat-client";

/** 界面上的一条消息。 */
export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  /** 用户输入的文字；回答的这个字段为空。 */
  content: string;
  status: "running" | "done" | "stopped" | "error";
  steps: Step[];
  answer?: Answer;
  error?: string;
  /** 换一个 API key 就能解决这个错误。 */
  keyProblem?: boolean;
  /** 连接断开了，客户端正在重新连接；回答仍在服务端继续。 */
  reconnecting?: boolean;
  /** 提问的时间，毫秒时间戳。刷新页面后接上的回答没有这个值。 */
  startedAt?: number | undefined;
  /** 服务端生成回答所用的时间。只有打开页面之后得到的回答才有。 */
  latencyMs?: number | undefined;
}

// crypto.randomUUID 只在 HTTPS 和 localhost 下可用，用局域网地址访问时会出错，所以使用递增编号。
let nextId = 0;
const newId = () => `m${++nextId}`;

const userMessage = (content: string): UiMessage => ({ id: newId(), role: "user", content, status: "done", steps: [] });

/** 把保存的对话转换为消息。没有回答的问题，说明被停止或失败了。 */
export function toMessages(turns: ConversationTurn[]): UiMessage[] {
  return turns.flatMap(({ question, answer, steps }) => {
    const reply = { id: newId(), role: "assistant" as const, content: "", steps };
    return [
      userMessage(question),
      answer ? { ...reply, status: "done", answer } : { ...reply, status: "error", error: "这个问题还没有得到回答。" },
    ];
  });
}

/** 填写或更换 API key 就能解决的错误。 */
const KEY_PROBLEMS: ReadonlySet<ApiError["code"]> = new Set(["llm_not_configured", "api_key_invalid", "api_key_no_balance"]);

/** 根据收到的事件更新消息。纯函数，返回新对象，React 才能发现变化。 */
function applyEvent(message: UiMessage, event: ChatEvent): UiMessage {
  switch (event.type) {
    case "start":
      return message;
    case "step":
      return { ...message, steps: [...message.steps, event.step] };
    case "answer":
      return { ...message, answer: event.answer };
    case "done":
      return { ...message, status: "done", latencyMs: event.usage?.latencyMs };
    case "error":
      return { ...message, status: "error", error: event.error.message, keyProblem: KEY_PROBLEMS.has(event.error.code) };
  }
}

/** 每次重新连接前的等待时间（毫秒）。总共约 15 秒，远小于服务端为访客保留的 30 秒。 */
const RECONNECT_DELAYS = [500, 1_000, 2_000, 4_000, 8_000];

/** 等待 `ms` 毫秒，并且浏览器恢复联网之后才完成。`signal` 中止时会失败。 */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    setTimeout(function check() {
      if (signal.aborted) return;
      if (navigator.onLine) {
        signal.removeEventListener("abort", abort);
        resolve();
      } else {
        window.addEventListener("online", check, { once: true });
      }
    }, ms);
  });
}

/** 把当前对话的 id 放在地址栏中，这样刷新或收藏后能回到这个对话。 */
const PARAM = "c";
function setAddress(id: string | undefined): void {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set(PARAM, id);
  else url.searchParams.delete(PARAM);
  window.history.replaceState(window.history.state, "", url);
}

/** 聊天页面的全部状态和操作：提问、重试、停止、新建和打开对话，以及断线重连。 */
export function useChat() {
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [conversationId, setConversationId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  /** 正在接收的回答或正在读取的对话，同一时间只有一个。 */
  const controllerRef = useRef<AbortController | null>(null);
  /** 服务端是否已经保存最后一个问题。如果没有，重试时需要重新发送问题内容。 */
  const storedRef = useRef(false);

  /** 正在接收的回答：重新连接或取消时需要的信息。 */
  const runRef = useRef<{ runId: string; seq: number } | null>(null);

  /** 显示一个回答的事件。连接断开时重新连接，并请求最后看到的事件之后的内容；这期间回答仍在服务端继续。 */
  const follow = useCallback(async (conversation: UiMessage[], first: (signal: AbortSignal) => AsyncIterable<StreamedEvent>, startedAt?: number) => {
    const controller = new AbortController();
    controllerRef.current = controller;
    runRef.current = null;
    const answer: UiMessage = { id: newId(), role: "assistant", content: "", status: "running", steps: [], startedAt };
    const update = (fn: (m: UiMessage) => UiMessage) =>
      setMessages((all) => all.map((m) => (m.id === answer.id ? fn(m) : m)));

    setMessages([...conversation, answer]);
    setLoadError(undefined);
    setBusy(true);
    // source 是获取事件流的方式：第一次是提问，断线之后换成重新连接。
    let source = first;
    let failures = 0;
    try {
      for (;;) {
        try {
          for await (const { event, runId, seq } of source(controller.signal)) {
            // 调用 reset() 或 open() 之后，屏幕上已经是另一个对话了。
            if (controllerRef.current !== controller) return;
            if (runId && seq !== undefined) {
              runRef.current = { runId, seq };
              // 收到了新事件，说明连接正常，重新计算失败次数。
              failures = 0;
            }
            if (event.type === "start") {
              storedRef.current = true;
              setConversationId(event.conversationId);
              setAddress(event.conversationId);
            }
            update((m) => ({ ...applyEvent(m, event), reconnecting: false }));
          }
          return;
        } catch (err) {
          if (controller.signal.aborted) throw err;
          const run = runRef.current;
          // 被服务端拒绝的请求（限流、对话不存在），再次请求也不会改变结果。
          const lost = !(err instanceof ChatRequestError) || err.error.code === "not_found";
          if (!run || !lost) throw err;
          const delay = RECONNECT_DELAYS[failures++];
          if (delay === undefined || (err instanceof ChatRequestError && err.error.code === "not_found")) {
            // 这次运行已经不存在了（早已结束，或者服务端重启过）。读取保存的对话就能知道结果。
            throw new LostRunError();
          }
          update((m) => ({ ...m, reconnecting: true }));
          await pause(delay, controller.signal);
          source = (signal) => resumeRun(run.runId, run.seq, signal);
        }
      }
    } catch (err) {
      // 区分三种结束方式：用户停止、没能接上回答、其他错误。
      if (controller.signal.aborted) {
        update((m) => ({ ...m, status: "stopped", reconnecting: false }));
      } else if (err instanceof LostRunError) {
        update((m) => ({ ...m, status: "error", reconnecting: false, error: "连接中断，没能接上回答。请刷新页面查看，或重新回答。" }));
      } else {
        const error = err instanceof ChatRequestError ? err.message : "连接中断，请重试。";
        const keyProblem = err instanceof ChatRequestError && KEY_PROBLEMS.has(err.error.code);
        update((m) => ({ ...m, status: "error", reconnecting: false, error, keyProblem }));
      }
    } finally {
      // 只有仍是当前请求时才清理，避免影响之后开始的请求。
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        runRef.current = null;
        setBusy(false);
      }
    }
  }, []);

  /** 发送问题，并接收它的回答。 */
  const run = useCallback(
    (conversation: UiMessage[], body: ChatBody) => follow(conversation, (signal) => streamChat(body, signal, getApiKey()), Date.now()),
    [follow],
  );

  /** 提出一个新问题。正在回答时忽略。 */
  const send = useCallback(
    (text: string) => {
      const content = text.trim();
      if (!content || controllerRef.current) return;
      storedRef.current = false;
      void run([...messages, userMessage(content)], { conversationId, content });
    },
    [messages, conversationId, run],
  );

  /** 用新的回答替换最后一个失败或被停止的回答。 */
  const retry = useCallback(() => {
    if (controllerRef.current) return;
    const lastUser = messages.findLastIndex((m) => m.role === "user");
    if (lastUser < 0) return;
    void run(
      messages.slice(0, lastUser + 1),
      conversationId && storedRef.current
        ? { conversationId, retry: true }
        : { conversationId, content: messages[lastUser]!.content },
    );
  }, [messages, conversationId, run]);

  /** 停止生成：先断开本地连接，再通知服务端取消。 */
  const stop = useCallback(() => {
    const run = runRef.current;
    controllerRef.current?.abort();
    if (run) void cancelRun(run.runId);
  }, []);

  /** 清空界面，开始新对话。 */
  const reset = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    storedRef.current = false;
    setBusy(false);
    setLoading(false);
    setLoadError(undefined);
    setMessages([]);
    setConversationId(undefined);
    setAddress(undefined);
  }, []);

  /** 打开一个历史对话。 */
  const open = useCallback(
    async (id: string) => {
      reset();
      const controller = new AbortController();
      controllerRef.current = controller;
      setLoading(true);
      // 在读取之前设置：如果读取失败，刷新页面会再次尝试同一个对话。
      setAddress(id);
      try {
        const { turns } = await getConversation(id, controller.signal);
        // 最后一个问题可能仍在回答中，例如刷新页面之后，或者是在另一台设备上提问的。
        const runId = turns.at(-1)?.answer ? undefined : await findActiveRun(id, controller.signal).catch(() => undefined);
        if (controllerRef.current !== controller) return;
        storedRef.current = true;
        setConversationId(id);
        const messages = toMessages(turns);
        if (runId) {
          // 让出控制权，由 follow 接管；从编号 0 开始，重新接收全部事件。
          controllerRef.current = null;
          setLoading(false);
          void follow(messages.slice(0, -1), (signal) => resumeRun(runId, 0, signal));
          return;
        }
        setMessages(messages);
      } catch (err) {
        if (controller.signal.aborted) return;
        setLoadError(err instanceof ChatRequestError ? err.message : "无法读取这个对话，请检查网络后刷新页面。");
      } finally {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
          setLoading(false);
        }
      }
    },
    [reset, follow],
  );

  // 页面打开时，如果地址栏中有对话 id，就直接打开它；离开页面时断开连接。
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get(PARAM);
    if (id) void open(id);
    return () => controllerRef.current?.abort();
  }, [open]);

  return { messages, conversationId, busy, loading, loadError, send, retry, stop, reset, open };
}

/** 连接断开，并且无法再接上原来的运行。 */
class LostRunError extends Error {
  override name = "LostRunError";
}
