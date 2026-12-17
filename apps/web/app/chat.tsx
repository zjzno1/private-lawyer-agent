"use client";

import { CHAT_LIMITS } from "@pla/shared";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useApiKey, useModelInfo } from "../lib/api-key";
import { useChat } from "../lib/use-chat";
import styles from "./chat.module.css";
import { Evidence } from "./evidence";
import { Icon } from "./icons";
import { Message } from "./message";
import { Shell } from "./shell";

const EXAMPLES = [
  "对方收了定金却把房子卖给别人，我能要求什么赔偿？",
  "合同里的违约金定得太高，可以要求降低吗？",
  "网购时误标成 1 元的商品，商家能取消订单吗？",
];

/** Distance from the bottom, in px, within which the view keeps following new steps. */
const FOLLOW_THRESHOLD = 80;

/** The character count only shows near the limit, where it matters. */
const COUNT_FROM = CHAT_LIMITS.maxUserChars * 0.9;

export function Chat() {
  const { messages, conversationId, busy, loading, loadError, send, retry, stop, reset, open } = useChat();
  const apiKey = useApiKey();
  const needsKey = useModelInfo()?.keyRequired === true && !apiKey;
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const followRef = useRef(true);
  const endRef = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);

  // An observer, because the end also moves out of view when the content grows, without any scrolling.
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setAtEnd(entry!.isIntersecting), {
      root: scrollRef.current,
      rootMargin: `0px 0px ${FOLLOW_THRESHOLD}px 0px`,
    });
    observer.observe(endRef.current!);
    return () => observer.disconnect();
  }, []);

  // Follow the progress, unless the user scrolled up to read something. The answer then arrives as a
  // whole, so it is shown from its beginning. A layout effect, because a late scroll would move the
  // citations away from under the pointer.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !followRef.current || messages.length === 0) return;
    if (messages.at(-1)?.answer) listRef.current?.lastElementChild?.scrollIntoView({ block: "start" });
    else el.scrollTop = el.scrollHeight;
  }, [messages]);

  function submit(text: string) {
    if (busy || loading || needsKey || !text.trim()) return;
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
  const empty = messages.length === 0 && !loading && !loadError;
  // Gone with its conversation, so there is nothing to reset.
  const [sourcesOf, setSourcesOf] = useState<string>();
  const sources = messages.find((m) => m.id === sourcesOf)?.answer;

  function startOver() {
    reset();
    inputRef.current?.focus();
  }

  return (
    <Shell
      chat={{
        currentId: conversationId,
        revision: `${conversationId} ${busy}`,
        onOpen: (id) => {
          followRef.current = true;
          void open(id);
        },
        onNew: startOver,
        onDeleted: (id) => {
          if (id === conversationId) reset();
        },
      }}
    >
      <h1 className={styles.srOnly}>合同问题咨询</h1>
      <div className={styles.columns}>
        <div className={styles.chat} data-empty={empty}>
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
            ) : empty ? (
              <h2 className={styles.greeting}>
                <Icon name="scale" size={28} />
                遇到了什么合同问题？
              </h2>
            ) : (
              <ol ref={listRef} className={styles.messages}>
                {messages.map((m) => (
                  <Message
                    key={m.id}
                    message={m}
                    onRetry={m === last && !busy ? retry : undefined}
                    sourcesShown={m.id === sourcesOf}
                    onShowSources={setSourcesOf}
                  />
                ))}
              </ol>
            )}
            <div ref={endRef} />
          </main>

          {/* Announces state changes only; reading out every step would be too much. */}
          <p role="status" className={styles.srOnly}>
            {busy ? "正在检索和分析" : last?.status === "done" ? "回答已完成" : ""}
          </p>

          <div className={styles.dock}>
            {messages.length > 0 && !atEnd && (
              <button
                type="button"
                className={styles.toEnd}
                aria-label="到底部"
                title="到底部"
                onClick={() => {
                  followRef.current = true;
                  scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
                }}
              >
                <Icon name="down" />
              </button>
            )}
            {needsKey && (
              <p className={styles.keyNotice}>
                <Icon name="key" />
                <span>
                  提问前请先<Link href="/api-key">填写你自己的 API key</Link>，费用由你的账户承担。
                </span>
              </p>
            )}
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
                rows={2}
                maxLength={CHAT_LIMITS.maxUserChars}
                placeholder={messages.length > 0 ? "继续追问，或补充事实" : "说明签了什么、发生了什么、你想要什么结果"}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKeyDown}
              />
              <div className={styles.bar}>
                <span className={styles.hint}>
                  {draft.length >= COUNT_FROM ? (
                    `${draft.length} / ${CHAT_LIMITS.maxUserChars} 字`
                  ) : (
                    <span className={styles.keys}>Enter 发送，Shift + Enter 换行</span>
                  )}
                </span>
                {/* Keys force two DOM nodes. A reused one could turn into a submit button while "stop" is clicked. */}
                {busy ? (
                  <button key="stop" type="button" className={styles.send} aria-label="停止" title="停止" onClick={stop}>
                    <span className={styles.stopMark} />
                  </button>
                ) : (
                  <button key="send" type="submit" className={styles.send} aria-label="发送" title="发送" disabled={loading || needsKey || !draft.trim()}>
                    <Icon name="send" size={18} />
                  </button>
                )}
              </div>
            </form>
            {empty && (
              <ul className={styles.examples} aria-label="示例问题">
                {EXAMPLES.map((text) => (
                  <li key={text}>
                    <button type="button" className={styles.example} disabled={needsKey} onClick={() => submit(text)}>
                      {text}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className={styles.disclaimer}>
              回答由 AI 生成，不构成法律意见，重要决定请咨询律师。对话保存在服务器上，可随时删除，请勿输入身份证号、银行卡号等敏感信息。
            </p>
          </div>
        </div>
        {sourcesOf && sources?.kind === "research" && (
          <Evidence messageId={sourcesOf} answer={sources} onClose={() => setSourcesOf(undefined)} />
        )}
      </div>
    </Shell>
  );
}
