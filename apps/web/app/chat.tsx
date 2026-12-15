"use client";

import { CHAT_LIMITS } from "@pla/shared";
import Link from "next/link";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useChat } from "../lib/use-chat";
import { AccountLink } from "./account-link";
import { ApiStatus } from "./api-status";
import styles from "./chat.module.css";
import { History } from "./history";
import { Message } from "./message";

const EXAMPLES = [
  "对方收了定金却把房子卖给别人，我能要求什么赔偿？",
  "合同里的违约金定得太高，可以要求降低吗？",
  "网购时误标成 1 元的商品，商家能取消订单吗？",
];

/** Distance from the bottom, in px, within which the view keeps following new steps. */
const FOLLOW_THRESHOLD = 80;

export function Chat() {
  const { messages, conversationId, busy, loading, loadError, send, retry, stop, reset, open } = useChat();
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const followRef = useRef(true);

  // Follow the progress, unless the user scrolled up to read something. The answer then arrives as a
  // whole, so it is shown from its beginning. A layout effect, because a late scroll would move the
  // citations away from under the pointer.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !followRef.current) return;
    if (messages.at(-1)?.answer) listRef.current?.lastElementChild?.scrollIntoView({ block: "start" });
    else el.scrollTop = el.scrollHeight;
  }, [messages]);

  function submit(text: string) {
    if (busy || loading || !text.trim()) return;
    followRef.current = true;
    send(text);
    setDraft("");
    inputRef.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter" || e.shiftKey) return;
    // Enter also confirms a Chinese IME candidate. Safari reports that only through keyCode 229.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    submit(draft);
  }

  const last = messages.at(-1);

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <h1 className={styles.title}>合同法律研究助手</h1>
        <ApiStatus />
        <History
          currentId={conversationId}
          onOpen={(id) => {
            followRef.current = true;
            void open(id);
          }}
          onDeleted={(id) => {
            if (id === conversationId) reset();
          }}
        />
        <Link href="/laws" className={styles.textButton}>
          查法条
        </Link>
        {(messages.length > 0 || loadError) && (
          <button type="button" className={styles.textButton} onClick={reset}>
            新对话
          </button>
        )}
        <AccountLink />
      </header>

      <main
        ref={scrollRef}
        className={styles.scroll}
        onScroll={(e) => {
          const el = e.currentTarget;
          followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD;
        }}
      >
        {loading ? (
          <p className={styles.messages}>正在读取对话…</p>
        ) : loadError ? (
          <p role="alert" className={styles.messages}>
            {loadError}
          </p>
        ) : messages.length === 0 ? (
          <section className={styles.empty}>
            <h2 className={styles.emptyTitle}>描述你遇到的合同问题</h2>
            <p>说明签了什么、发生了什么、你想要什么结果。信息越具体，分析越有针对性。</p>
            <ul className={styles.examples}>
              {EXAMPLES.map((text) => (
                <li key={text}>
                  <button type="button" className={styles.example} onClick={() => submit(text)}>
                    {text}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <ol ref={listRef} className={styles.messages}>
            {messages.map((m) => (
              <Message key={m.id} message={m} onRetry={m === last && !busy ? retry : undefined} />
            ))}
          </ol>
        )}
      </main>

      {/* Announces state changes only; reading out every step would be too much. */}
      <p role="status" className={styles.srOnly}>
        {busy ? "正在检索和分析" : last?.status === "done" ? "回答已完成" : ""}
      </p>

      <form
        className={styles.composer}
        onSubmit={(e) => {
          e.preventDefault();
          submit(draft);
        }}
      >
        <label htmlFor="question" className={styles.srOnly}>
          你的问题
        </label>
        <textarea
          id="question"
          ref={inputRef}
          className={styles.input}
          rows={3}
          maxLength={CHAT_LIMITS.maxUserChars}
          placeholder="输入问题，Enter 发送，Shift + Enter 换行"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {/* Keys force two DOM nodes. A reused one could turn into a submit button while "stop" is clicked. */}
        {busy ? (
          <button key="stop" type="button" className={styles.secondaryButton} onClick={stop}>
            停止
          </button>
        ) : (
          <button key="send" type="submit" className={styles.primaryButton} disabled={loading || !draft.trim()}>
            发送
          </button>
        )}
        <p className={styles.disclaimer}>
          回答由 AI 生成，不构成法律意见，重要决定请咨询律师。对话会保存在服务器上，可以在“历史对话”中删除，登录后可在其他设备查看，请勿输入身份证号、银行卡号等敏感信息。
        </p>
      </form>
    </div>
  );
}
