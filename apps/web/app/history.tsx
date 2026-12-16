"use client";

import type { ConversationList } from "@pla/shared";
import Link from "next/link";
import { useRef, useState } from "react";
import { filterByTitle, groupByAge } from "../lib/history-groups";
import { Icon } from "./icons";
import styles from "./shell.module.css";

export interface HistoryProps {
  data: ConversationList | undefined;
  failed: boolean;
  query: string;
  currentId: string | undefined;
  /** Opens a conversation without leaving the page. Without it, the links lead to the chat. */
  onOpen: ((id: string) => void) | undefined;
  onReload: () => void;
  /** Rejects if it failed. */
  onDelete: (id: string) => Promise<void>;
}

export function History({ data, failed, query, currentId, onOpen, onReload, onDelete }: HistoryProps) {
  const [confirming, setConfirming] = useState<string>();
  const [status, setStatus] = useState("");
  const statusRef = useRef<HTMLParagraphElement>(null);

  async function remove(id: string) {
    try {
      await onDelete(id);
      setStatus("对话已删除。");
    } catch {
      setStatus("删除失败，请重试。");
    }
    setConfirming(undefined);
    // The button that had the focus is gone.
    statusRef.current?.focus();
  }

  const shown = data ? filterByTitle(data.conversations, query) : [];
  return (
    <nav className={styles.history} aria-label="历史对话" aria-busy={!data && !failed}>
      <p ref={statusRef} tabIndex={-1} role="status" className={styles.note}>
        {status}
      </p>
      {failed && (
        <div className={styles.note}>
          <p role="alert">无法读取历史对话。</p>
          <button type="button" className={styles.textButton} onClick={onReload}>
            重新加载
          </button>
        </div>
      )}
      {data && shown.length === 0 && (
        <p className={styles.note}>{query.trim() ? "没有找到相关对话。" : "还没有对话，提问后会自动保存在这里。"}</p>
      )}
      {groupByAge(shown).map((group) => (
        <section key={group.label}>
          <h2 className={styles.groupLabel}>{group.label}</h2>
          <ul className={styles.list}>
            {group.conversations.map(({ id, title }) =>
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
                  <Link
                    href={`/?c=${id}`}
                    prefetch={false}
                    className={styles.open}
                    title={title}
                    aria-current={id === currentId ? "page" : undefined}
                    onClick={(e) => {
                      // A modified click opens a new tab, as with any link.
                      if (!onOpen || e.metaKey || e.ctrlKey || e.shiftKey) return;
                      e.preventDefault();
                      onOpen(id);
                    }}
                  >
                    {title}
                  </Link>
                  <button
                    type="button"
                    className={styles.delete}
                    aria-label={`删除“${title}”`}
                    title="删除"
                    onClick={() => {
                      setStatus("");
                      setConfirming(id);
                    }}
                  >
                    <Icon name="trash" />
                  </button>
                </li>
              ),
            )}
          </ul>
        </section>
      ))}
      {data && data.conversations.length > 0 && !query.trim() && (
        <p className={styles.note}>
          {data.retentionDays} 天没有新问题的对话会自动删除。没有登录时，只有这个浏览器能打开它们，清除浏览器数据后无法找回。
        </p>
      )}
    </nav>
  );
}
