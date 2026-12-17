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

/** 距离底部多少像素以内，页面会继续跟随新的进度滚动。 */
const FOLLOW_THRESHOLD = 80;

/** 只在接近上限时才显示字数，平时不需要。 */
const COUNT_FROM = CHAT_LIMITS.maxUserChars * 0.9;

/** 聊天页面。数据和网络逻辑都在 useChat 中，这里只负责界面、滚动和键盘操作。 */
export function Chat() {
  const { messages, conversationId, busy, loading, loadError, send, retry, stop, reset, open } = useChat();
  const apiKey = useApiKey();
  const needsKey = useModelInfo()?.keyRequired === true && !apiKey;
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  // 是否跟随新内容滚动。用 ref 而不是 state，因为改变它不需要重新渲染。
  const followRef = useRef(true);
  const endRef = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);

  // 使用 IntersectionObserver，因为内容变长时，即使没有滚动，底部也会移出视野。
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setAtEnd(entry!.isIntersecting), {
      root: scrollRef.current,
      rootMargin: `0px 0px ${FOLLOW_THRESHOLD}px 0px`,
    });
    observer.observe(endRef.current!);
    return () => observer.disconnect();
  }, []);

  // 跟随进度滚动，除非用户向上滚动去阅读内容。回答是一次性整体送达的，所以从开头开始显示。使用 layout effect，
  // 是因为滚动太晚会让引文从鼠标指针下移开。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !followRef.current || messages.length === 0) return;
    if (messages.at(-1)?.answer) listRef.current?.lastElementChild?.scrollIntoView({ block: "start" });
    else el.scrollTop = el.scrollHeight;
  }, [messages]);

  /** 发送问题，并恢复自动跟随。 */
  function submit(text: string) {
    if (busy || loading || needsKey || !text.trim()) return;
    followRef.current = true;
    send(text);
    setDraft("");
    inputRef.current?.focus();
  }

  /** Enter 发送，Shift + Enter 换行。 */
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter" || e.shiftKey) return;
    // Enter 也用来确认中文输入法的候选词。Safari 只能通过 keyCode 229 判断。
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    submit(draft);
  }

  const last = messages.at(-1);
  const empty = messages.length === 0 && !loading && !loadError;
  // 对话切换后，对应的消息不存在了，面板自然关闭，所以不需要重置。
  const [sourcesOf, setSourcesOf] = useState<string>();
  const sources = messages.find((m) => m.id === sourcesOf)?.answer;

  /** 开始新对话，并把焦点放回输入框。 */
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

          {/* 只播报状态变化；把每一步都读出来会太吵。 */}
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
                {/* 使用不同的 key 强制生成两个 DOM 节点。如果复用同一个节点，点击“停止”
                    的瞬间它可能变成提交按钮。 */}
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
