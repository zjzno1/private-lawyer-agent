"use client";

import type { ConversationList } from "@pla/shared";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { deleteConversation, listConversations } from "../lib/chat-client";
import { setCollapsed } from "../lib/sidebar";
import { AccountLink } from "./account-link";
import { ApiStatus } from "./api-status";
import { History } from "./history";
import { Icon } from "./icons";
import styles from "./shell.module.css";
import { ThemeToggle } from "./theme-toggle";

/** What the sidebar does on the chat page, where it acts on the open conversation instead of leading to it. */
interface ChatActions {
  currentId: string | undefined;
  /** The list is loaded again when this changes: a question was asked or answered. */
  revision: string;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDeleted: (id: string) => void;
}

interface Props {
  current?: "laws" | "api-key";
  chat?: ChatActions;
  children: ReactNode;
}

/** Matches the breakpoint in shell.module.css. */
const WIDE = "(min-width: 48rem)";

/** Every page: the sidebar (a drawer on narrow screens) beside the page. */
export function Shell({ current, chat, children }: Props) {
  const [data, setData] = useState<ConversationList>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [drawer, setDrawer] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const revision = chat?.revision;

  useEffect(() => {
    const controller = new AbortController();
    listConversations(controller.signal)
      .then((list) => {
        setData(list);
        setFailed(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [attempt, revision]);

  const close = useCallback(() => dialogRef.current?.close(), []);

  async function remove(id: string) {
    await deleteConversation(id);
    setData((d) => d && { ...d, conversations: d.conversations.filter((c) => c.id !== id) });
    chat?.onDeleted(id);
  }

  const sidebar = (onHide: () => void, hideLabel: string) => (
    <Sidebar
      current={current}
      onHide={onHide}
      hideLabel={hideLabel}
      // Both do nothing to an open drawer when the sidebar is fixed.
      onNew={
        chat &&
        (() => {
          close();
          chat.onNew();
        })
      }
      history={(query) => (
        <History
          data={data}
          failed={failed && !data}
          query={query}
          currentId={chat?.currentId}
          onOpen={
            chat &&
            ((id) => {
              close();
              chat.onOpen(id);
            })
          }
          onReload={() => setAttempt((n) => n + 1)}
          onDelete={remove}
        />
      )}
    />
  );

  return (
    <div className={styles.shell}>
      <div className={styles.sidebar}>{sidebar(() => setCollapsed(true), "收起侧边栏")}</div>

      {/* A modal dialog keeps the focus inside, closes on Escape and returns the focus to the button. */}
      <dialog
        ref={dialogRef}
        className={styles.drawer}
        aria-label="侧边栏"
        onClose={() => setDrawer(false)}
        onClick={(e) => {
          // The content fills the dialog, so only a click on the backdrop has the dialog as its target.
          if (e.target === e.currentTarget) close();
        }}
      >
        {drawer && sidebar(close, "关闭侧边栏")}
      </dialog>

      <div className={styles.page}>
        <div className={styles.topbar}>
          <button
            type="button"
            className={styles.iconButton}
            aria-label="打开侧边栏"
            title="打开侧边栏"
            onClick={() => {
              if (window.matchMedia(WIDE).matches) return setCollapsed(false);
              setDrawer(true);
              dialogRef.current?.showModal();
            }}
          >
            <Icon name="panel" size={18} />
          </button>
          <span className={styles.topName}>合同法律研究助手</span>
          <NewChat onNew={chat?.onNew} className={styles.iconButton} compact />
        </div>
        {children}
      </div>
    </div>
  );
}

function NewChat({ onNew, className, compact = false }: { onNew: (() => void) | undefined; className: string | undefined; compact?: boolean }) {
  const label = "开启新对话";
  const content = (
    <>
      <Icon name="newChat" size={compact ? 18 : 16} />
      {!compact && label}
    </>
  );
  const props = { className, "aria-label": label, title: compact ? label : undefined };
  return onNew ? (
    <button type="button" {...props} onClick={onNew}>
      {content}
    </button>
  ) : (
    <Link href="/" {...props}>
      {content}
    </Link>
  );
}

interface SidebarProps {
  current: Props["current"];
  onHide: () => void;
  hideLabel: string;
  onNew: (() => void) | undefined;
  history: (query: string) => ReactNode;
}

function Sidebar({ current, onHide, hideLabel, onNew, history }: SidebarProps) {
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLButtonElement>(null);

  function stopSearching() {
    setSearching(false);
    setQuery("");
    searchRef.current?.focus();
  }

  return (
    <div className={styles.content}>
      <div className={styles.head}>
        <span className={styles.brand}>
          <Icon name="scale" size={20} />
          合同法律助手
        </span>
        <button
          ref={searchRef}
          type="button"
          className={styles.iconButton}
          aria-label="搜索对话"
          title="搜索对话"
          aria-expanded={searching}
          onClick={() => (searching ? stopSearching() : setSearching(true))}
        >
          <Icon name="search" />
        </button>
        <button type="button" className={styles.iconButton} aria-label={hideLabel} title={hideLabel} onClick={onHide}>
          <Icon name="panel" />
        </button>
      </div>

      <NewChat onNew={onNew} className={styles.newChat} />
      <Link href="/laws" className={styles.open} aria-current={current === "laws" ? "page" : undefined}>
        <Icon name="book" />
        查法条
      </Link>
      <Link href="/api-key" className={styles.open} aria-current={current === "api-key" ? "page" : undefined}>
        <Icon name="key" />
        API key
      </Link>
      {searching && (
        <input
          type="search"
          className={styles.search}
          aria-label="按标题搜索对话"
          placeholder="按标题搜索"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            // In the drawer, Escape would close the whole dialog too.
            e.preventDefault();
            e.stopPropagation();
            stopSearching();
          }}
        />
      )}

      {history(query)}

      <div className={styles.foot}>
        <ApiStatus />
        <div className={styles.footRow}>
          <AccountLink />
          <ThemeToggle />
        </div>
      </div>
    </div>
  );
}
