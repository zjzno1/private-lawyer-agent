"use client";

import { answerToText, type Answer, type ChatEvent, type ChatTurn, type Step } from "@pla/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatRequestError, streamChat, toHistory } from "./chat-client";

export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  /** The user's text; empty for answers. */
  content: string;
  status: "running" | "done" | "stopped" | "error";
  steps: Step[];
  answer?: Answer;
  error?: string;
}

function toTurn(message: UiMessage): ChatTurn {
  if (message.role === "user") return { role: "user", content: message.content };
  const { answer } = message;
  return answer
    ? { role: "assistant", content: answerToText(answer), kind: answer.kind }
    : { role: "assistant", content: "" };
}

// crypto.randomUUID only exists on HTTPS and localhost, so it would break over a plain LAN address.
let nextId = 0;
const newId = () => `m${++nextId}`;

function applyEvent(message: UiMessage, event: ChatEvent): UiMessage {
  switch (event.type) {
    case "start":
      return message;
    case "step":
      return { ...message, steps: [...message.steps, event.step] };
    case "answer":
      return { ...message, answer: event.answer };
    case "done":
      return { ...message, status: "done" };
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
    const answer: UiMessage = { id: newId(), role: "assistant", content: "", status: "running", steps: [] };
    const update = (fn: (m: UiMessage) => UiMessage) =>
      setMessages((all) => all.map((m) => (m.id === answer.id ? fn(m) : m)));

    setMessages([...conversation, answer]);
    setBusy(true);
    try {
      const history = toHistory(conversation.map(toTurn));
      for await (const event of streamChat(history, controller.signal)) {
        update((m) => applyEvent(m, event));
      }
    } catch (err) {
      if (controller.signal.aborted) {
        update((m) => ({ ...m, status: "stopped" }));
      } else {
        const error = err instanceof ChatRequestError ? err.message : "连接中断，请重试。";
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
      void run([...messages, { id: newId(), role: "user", content, status: "done", steps: [] }]);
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
