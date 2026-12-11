"use client";

import type { ConversationList } from "@pla/shared";
import { useEffect, useRef, useState } from "react";
import { deleteConversation, listConversations } from "../lib/chat-client";
import styles from "./history.module.css";

interface Props {
  currentId: string | undefined;
  onOpen: (id: string) => void;
  onDeleted: (id: string) => void;
}

const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function History(props: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const close = () => dialogRef.current?.close();

  return (
    <>
      <button
        type="button"
        className={styles.textButton}
        onClick={() => {
          setIsOpen(true);
          dialogRef.current?.showModal();
        }}
      >
        历史对话
      </button>
      {/* A modal dialog keeps the focus inside, closes on Escape and returns the focus to the button. */}
      <dialog
        ref={dialogRef}
        className={styles.drawer}
        aria-labelledby="history-title"
        onClose={() => setIsOpen(false)}
        onClick={(e) => {
          // The content fills the dialog, so only a click on the backdrop has the dialog as its target.
          if (e.target === e.currentTarget) close();
        }}
      >
        <div className={styles.content}>
          <div className={styles.head}>
            <h2 id="history-title" className={styles.title}>
              历史对话
            </h2>
            <button type="button" className={styles.textButton} onClick={close}>
              关闭
            </button>
          </div>
          {/* Mounted only while open, so the list is always loaded fresh. */}
          {isOpen && (
            <List
              {...props}
              onOpen={(id) => {
                close();
                props.onOpen(id);
              }}
            />
          )}
        </div>
      </dialog>
    </>
  );
}

function List({ currentId, onOpen, onDeleted }: Props) {
  const [data, setData] = useState<ConversationList>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirming, setConfirming] = useState<string>();
  const [status, setStatus] = useState("");
  const statusRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    listConversations(controller.signal)
      .then(setData)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [attempt]);

  async function remove(id: string) {
    try {
      await deleteConversation(id);
      setData((d) => d && { ...d, conversations: d.conversations.filter((c) => c.id !== id) });
      setStatus("对话已删除。");
      onDeleted(id);
    } catch {
      setStatus("删除失败，请重试。");
    }
    setConfirming(undefined);
    // The button that had the focus is gone.
    statusRef.current?.focus();
  }

  if (failed) {
    return (
      <div className={styles.message}>
        <p role="alert">无法读取历史对话，请检查网络后重试。</p>
        <button
          type="button"
          className={styles.textButton}
          onClick={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          重新加载
        </button>
      </div>
    );
  }
  if (!data) return <p className={styles.message}>正在读取…</p>;

  return (
    <>
      <p ref={statusRef} tabIndex={-1} role="status" className={styles.status}>
        {status}
      </p>
      {data.conversations.length === 0 ? (
        <p className={styles.message}>还没有对话。提出第一个问题后，会自动保存在这里。</p>
      ) : (
        <ul className={styles.list}>
          {data.conversations.map(({ id, title, updatedAt }) =>
            confirming === id ? (
              <li key={id} className={styles.confirm}>
                <p>删除“{title}”？删除后无法恢复。</p>
                <button type="button" className={styles.dangerButton} onClick={() => void remove(id)}>
                  删除对话
                </button>
                <button type="button" className={styles.textButton} autoFocus onClick={() => setConfirming(undefined)}>
                  保留
                </button>
              </li>
            ) : (
              <li key={id} className={styles.item}>
                <button
                  type="button"
                  className={styles.open}
                  aria-current={id === currentId ? "true" : undefined}
                  onClick={() => onOpen(id)}
                >
                  <span className={styles.itemTitle}>{title}</span>
                  <time dateTime={updatedAt} className={styles.time}>
                    {dateFormat.format(new Date(updatedAt))}
                  </time>
                </button>
                <button
                  type="button"
                  className={styles.textButton}
                  aria-label={`删除“${title}”`}
                  onClick={() => setConfirming(id)}
                >
                  删除
                </button>
              </li>
            ),
          )}
        </ul>
      )}
      <p className={styles.footnote}>
        对话保存在服务器上，{data.retentionDays} 天没有新问题就会自动删除。只有这个浏览器能打开它们，清除浏览器数据后将无法找回。
      </p>
    </>
  );
}
