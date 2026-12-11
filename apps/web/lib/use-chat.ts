"use client";

import type { ChatEvent } from "@pla/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatRequestError, streamChat, toHistory } from "./chat-client";

export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "waiting" | "thinking" | "streaming" | "done" | "stopped" | "error";
  /** The answer hit the output limit. */
  truncated?: boolean;
  error?: string;
}

// crypto.randomUUID only exists on HTTPS and localhost, so it would break over a plain LAN address.
let nextId = 0;
const newId = () => `m${++nextId}`;

function applyEvent(message: UiMessage, event: ChatEvent): UiMessage {
  switch (event.type) {
    case "start":
      return message;
    case "thinking":
      return { ...message, status: "thinking" };
    case "delta":
      return { ...message, status: "streaming", content: message.content + event.text };
    case "done":
      if (event.finishReason === "content_filter") {
        return { ...message, status: "error", error: "回答被模型服务的内容审核拦截，请调整问题后重试。" };
      }
      if (message.content === "") return { ...message, status: "error", error: "模型没有返回内容，请重试。" };
      return { ...message, status: "done", truncated: event.finishReason === "length" };
    case "error":
      return { ...message, status: "error", error: event.error.message };
  }
}

export function useChat() {
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const run = useCallback(async (conversation: UiMessage[]) => {
    const controller = new AbortController();
    controllerRef.current = controller;
    const answer: UiMessage = { id: newId(), role: "assistant", content: "", status: "waiting" };
    const update = (fn: (m: UiMessage) => UiMessage) =>
      setMessages((all) => all.map((m) => (m.id === answer.id ? fn(m) : m)));

    setMessages([...conversation, answer]);
    setBusy(true);
    try {
      const history = toHistory(conversation.map(({ role, content }) => ({ role, content })));
      for await (const event of streamChat(history, controller.signal)) {
        update((m) => applyEvent(m, event));
      }
    } catch (err) {
      if (controller.signal.aborted) {
        update((m) => ({ ...m, status: "stopped" }));
      } else {
        const error = err instanceof ChatRequestError ? err.message : "连接中断，回答可能不完整，请重试。";
        update((m) => ({ ...m, status: "error", error }));
      }
    } finally {
      // After reset() a newer run may already own the state.
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setBusy(false);
      }
    }
  }, []);

  const send = useCallback(
    (text: string) => {
      const content = text.trim();
      if (!content || controllerRef.current) return;
      void run([...messages, { id: newId(), role: "user", content, status: "done" }]);
    },
    [messages, run],
  );

  /** Replaces the last answer with a new one. */
  const retry = useCallback(() => {
    if (controllerRef.current) return;
    const lastUser = messages.findLastIndex((m) => m.role === "user");
    if (lastUser >= 0) void run(messages.slice(0, lastUser + 1));
  }, [messages, run]);

  const stop = useCallback(() => controllerRef.current?.abort(), []);

  const reset = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setBusy(false);
    setMessages([]);
  }, []);

  return { messages, busy, send, retry, stop, reset };
}
