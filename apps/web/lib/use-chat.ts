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

export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  /** The user's text; empty for answers. */
  content: string;
  status: "running" | "done" | "stopped" | "error";
  steps: Step[];
  answer?: Answer;
  error?: string;
  /** The error can be solved by entering another API key. */
  keyProblem?: boolean;
  /** The connection dropped and the client is reconnecting to the answer, which goes on on the server. */
  reconnecting?: boolean;
  /** When the question was sent, in ms since the epoch. Unknown for an answer picked up after a reload. */
  startedAt?: number | undefined;
  /** How long the server worked on the answer. Known only for answers given since the page was opened. */
  latencyMs?: number | undefined;
}

// crypto.randomUUID only exists on HTTPS and localhost, so it would break over a plain LAN address.
let nextId = 0;
const newId = () => `m${++nextId}`;

const userMessage = (content: string): UiMessage => ({ id: newId(), role: "user", content, status: "done", steps: [] });

/** A stored conversation as messages. A question without an answer was stopped or failed. */
export function toMessages(turns: ConversationTurn[]): UiMessage[] {
  return turns.flatMap(({ question, answer, steps }) => {
    const reply = { id: newId(), role: "assistant" as const, content: "", steps };
    return [
      userMessage(question),
      answer ? { ...reply, status: "done", answer } : { ...reply, status: "error", error: "这个问题还没有得到回答。" },
    ];
  });
}

const KEY_PROBLEMS: ReadonlySet<ApiError["code"]> = new Set(["llm_not_configured", "api_key_invalid", "api_key_no_balance"]);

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

/** Waits between reconnects, in ms. About 15 s in all, well inside the 30 s the server waits for visitors. */
const RECONNECT_DELAYS = [500, 1_000, 2_000, 4_000, 8_000];

/** Resolves after `ms`, and only once the browser is online again. Rejects if `signal` aborts. */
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

/** The open conversation is kept in the address, so that a reload or a bookmark returns to it. */
const PARAM = "c";
function setAddress(id: string | undefined): void {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set(PARAM, id);
  else url.searchParams.delete(PARAM);
  window.history.replaceState(window.history.state, "", url);
}

export function useChat() {
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [conversationId, setConversationId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  /** The answer or the conversation being loaded. Only one at a time. */
  const controllerRef = useRef<AbortController | null>(null);
  /** Whether the server has the last question. If not, a retry has to send it again. */
  const storedRef = useRef(false);

  /** The answer being followed: what is needed to reconnect to it or to cancel it. */
  const runRef = useRef<{ runId: string; seq: number } | null>(null);

  /**
   * Shows the events of an answer. If the connection drops, reconnects and asks for the events after the last
   * one seen; the server kept the answer going meanwhile.
   */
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
    let source = first;
    let failures = 0;
    try {
      for (;;) {
        try {
          for await (const { event, runId, seq } of source(controller.signal)) {
            // After reset() or open() another conversation is on screen.
            if (controllerRef.current !== controller) return;
            if (runId && seq !== undefined) {
              runRef.current = { runId, seq };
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
          // A rejected request (rate limit, unknown conversation) will not change by asking again.
          const lost = !(err instanceof ChatRequestError) || err.error.code === "not_found";
          if (!run || !lost) throw err;
          const delay = RECONNECT_DELAYS[failures++];
          if (delay === undefined || (err instanceof ChatRequestError && err.error.code === "not_found")) {
            // The run is gone (finished long ago, or the server restarted). The stored conversation tells how it ended.
            throw new LostRunError();
          }
          update((m) => ({ ...m, reconnecting: true }));
          await pause(delay, controller.signal);
          source = (signal) => resumeRun(run.runId, run.seq, signal);
        }
      }
    } catch (err) {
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
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        runRef.current = null;
        setBusy(false);
      }
    }
  }, []);

  const run = useCallback(
    (conversation: UiMessage[], body: ChatBody) => follow(conversation, (signal) => streamChat(body, signal, getApiKey()), Date.now()),
    [follow],
  );

  const send = useCallback(
    (text: string) => {
      const content = text.trim();
      if (!content || controllerRef.current) return;
      storedRef.current = false;
      void run([...messages, userMessage(content)], { conversationId, content });
    },
    [messages, conversationId, run],
  );

  /** Replaces the last answer, which failed or was stopped, with a new one. */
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

  const stop = useCallback(() => {
    const run = runRef.current;
    controllerRef.current?.abort();
    if (run) void cancelRun(run.runId);
  }, []);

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

  const open = useCallback(
    async (id: string) => {
      reset();
      const controller = new AbortController();
      controllerRef.current = controller;
      setLoading(true);
      // Set before loading: if that fails, a reload tries the same conversation again.
      setAddress(id);
      try {
        const { turns } = await getConversation(id, controller.signal);
        // The last question may still be being answered, e.g. after a reload or on another device.
        const runId = turns.at(-1)?.answer ? undefined : await findActiveRun(id, controller.signal).catch(() => undefined);
        if (controllerRef.current !== controller) return;
        storedRef.current = true;
        setConversationId(id);
        const messages = toMessages(turns);
        if (runId) {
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

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get(PARAM);
    if (id) void open(id);
    return () => controllerRef.current?.abort();
  }, [open]);

  return { messages, conversationId, busy, loading, loadError, send, retry, stop, reset, open };
}

class LostRunError extends Error {
  override name = "LostRunError";
}
