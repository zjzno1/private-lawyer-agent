import { memo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { UiMessage } from "../lib/use-chat";
import styles from "./chat.module.css";

const PENDING_LABEL: Partial<Record<UiMessage["status"], string>> = {
  waiting: "正在连接模型…",
  thinking: "正在思考…",
};

interface Props {
  message: UiMessage;
  /** Set on the last answer only. */
  onRetry?: (() => void) | undefined;
}

/** Memoized so that a streaming answer does not re-parse the Markdown of every earlier message. */
export const Message = memo(function Message({ message, onRetry }: Props) {
  if (message.role === "user") {
    return (
      <li className={styles.user}>
        <span className={styles.srOnly}>你：</span>
        {message.content}
      </li>
    );
  }

  const pending = PENDING_LABEL[message.status];
  return (
    <li className={styles.assistant} aria-busy={message.status === "streaming"}>
      <span className={styles.srOnly}>助手：</span>
      {pending && <p className={styles.pending}>{pending}</p>}
      {message.content && (
        <div className={styles.markdown}>
          {/* Images are blocked: a URL in model output could leak the conversation when it loads. */}
          <Markdown
            remarkPlugins={[remarkGfm]}
            disallowedElements={["img"]}
            components={{
              a: ({ href, children }) => (
                <a href={href} target="_blank" rel="noopener noreferrer nofollow">
                  {children}
                </a>
              ),
            }}
          >
            {message.content}
          </Markdown>
        </div>
      )}
      {message.truncated && <p className={styles.note}>回答达到长度上限，内容不完整。可以让助手继续。</p>}
      {message.status === "stopped" && <p className={styles.note}>已停止生成。</p>}
      {message.status === "error" && (
        <p role="alert" className={styles.error}>
          {message.error}
        </p>
      )}
      {onRetry && (message.status === "error" || message.status === "stopped") && (
        <button type="button" className={styles.textButton} onClick={onRetry}>
          重新回答
        </button>
      )}
    </li>
  );
});
