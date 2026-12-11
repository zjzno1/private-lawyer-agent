"use client";

import type { Answer, ChatBody, ChatEvent, ConversationTurn, Step } from "@pla/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatRequestError, getConversation, streamChat } from "./chat-client";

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

  const run = useCallback(async (conversation: UiMessage[], body: ChatBody) => {
    const controller = new AbortController();
    controllerRef.current = controller;
    const answer: UiMessage = { id: newId(), role: "assistant", content: "", status: "running", steps: [] };
    const update = (fn: (m: UiMessage) => UiMessage) =>
      setMessages((all) => all.map((m) => (m.id === answer.id ? fn(m) : m)));

    setMessages([...conversation, answer]);
    setLoadError(undefined);
    setBusy(true);
    try {
      for await (const event of streamChat(body, controller.signal)) {
        // After reset() or open() another conversation is on screen.
        if (controllerRef.current !== controller) return;
        if (event.type === "start") {
          storedRef.current = true;
          setConversationId(event.conversationId);
          setAddress(event.conversationId);
        }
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

  const stop = useCallback(() => controllerRef.current?.abort(), []);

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
        if (controllerRef.current !== controller) return;
        storedRef.current = true;
        setMessages(toMessages(turns));
        setConversationId(id);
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
    [reset],
  );

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get(PARAM);
    if (id) void open(id);
    return () => controllerRef.current?.abort();
  }, [open]);

  return { messages, conversationId, busy, loading, loadError, send, retry, stop, reset, open };
}
