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

/** 侧边栏在聊天页面上的行为：直接操作当前打开的对话，而不是跳转过去。 */
interface ChatActions {
  currentId: string | undefined;
  /** 这个值改变时会重新读取列表：提出了问题，或者得到了回答。 */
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

/** 与 shell.module.css 中的断点一致。 */
const WIDE = "(min-width: 48rem)";

/** 所有页面共用的布局：侧边栏（窄屏上是抽屉）和页面内容。 */
export function Shell({ current, chat, children }: Props) {
  const [data, setData] = useState<ConversationList>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [drawer, setDrawer] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const revision = chat?.revision;

  // 读取历史对话；attempt 改变（点击重新加载）或 revision 改变时重新读取。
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

  /** 删除对话，并直接从本地列表中移除，不必重新读取。 */
  async function remove(id: string) {
    await deleteConversation(id);
    setData((d) => d && { ...d, conversations: d.conversations.filter((c) => c.id !== id) });
    chat?.onDeleted(id);
  }

  // 固定的侧边栏和抽屉使用同样的内容，只是隐藏的方式不同。
  const sidebar = (onHide: () => void, hideLabel: string) => (
    <Sidebar
      current={current}
      onHide={onHide}
      hideLabel={hideLabel}
      // 侧边栏固定显示时，close 对没有打开的抽屉不起作用。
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

      {/* 模态对话框会把焦点限制在内部，按 Escape 关闭，并把焦点还给按钮。 */}
      <dialog
        ref={dialogRef}
        className={styles.drawer}
        aria-label="侧边栏"
        onClose={() => setDrawer(false)}
        onClick={(e) => {
          // 内容填满了对话框，所以只有点击背景时，事件目标才是对话框本身。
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

/** “开启新对话”：在聊天页面上是按钮，在其他页面上是链接。 */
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

/** 侧边栏的内容：品牌、搜索、新对话、查法条、历史对话和底部状态。 */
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
            // 在抽屉中，Escape 还会关闭整个对话框，所以要阻止。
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
