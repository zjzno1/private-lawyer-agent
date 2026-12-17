import { answerToText, type Step } from "@pla/shared";
import Link from "next/link";
import { memo, useEffect, useState } from "react";
import { citedSources, formatSeconds } from "../lib/evidence";
import type { UiMessage } from "../lib/use-chat";
import { Answer } from "./answer";
import styles from "./chat.module.css";
import { CopyButton } from "./copy-button";
import { Icon } from "./icons";

interface Props {
  message: UiMessage;
  /** Set on the last answer only. */
  onRetry?: (() => void) | undefined;
  /** Whether the side panel shows the statutes of this answer. */
  sourcesShown: boolean;
  onShowSources: (messageId: string | undefined) => void;
}

export const Message = memo(function Message({ message, onRetry, sourcesShown, onShowSources }: Props) {
  if (message.role === "user") {
    return (
      <li className={styles.user}>
        <span className={styles.srOnly}>你：</span>
        {message.content}
      </li>
    );
  }

  const { status, steps, answer } = message;
  const running = status === "running";
  return (
    <li className={styles.assistant} aria-busy={running}>
      <span className={styles.srOnly}>助手：</span>
      {running ? (
        <div className={styles.progress}>
          <p className={styles.working}>
            <span className={styles.spinner} aria-hidden="true" />
            {steps.length === 0 ? "正在连接" : "正在分析"}
            {message.startedAt !== undefined && <Elapsed since={message.startedAt} />}
          </p>
          <Steps steps={steps} running />
          {message.reconnecting && <p className={styles.note}>网络中断，正在重新连接，回答在服务器上继续进行…</p>}
        </div>
      ) : (
        answer?.kind === "research" && (
          <details className={styles.progress}>
            <summary>
              检索过程（{steps.length} 步{message.latencyMs !== undefined && `，用时 ${formatSeconds(message.latencyMs)}`}）
              <Icon name="chevron" size={14} className={styles.chevron} />
            </summary>
            <Steps steps={steps} />
          </details>
        )
      )}
      {answer && <Answer answer={answer} messageId={message.id} />}
      {status === "stopped" && <p className={styles.note}>已停止生成。</p>}
      {status === "error" && (
        <p role="alert" className={styles.error}>
          {message.error}
        </p>
      )}
      {!running && (
        <div className={styles.actions}>
          {answer && <CopyButton text={() => answerToText(answer)} label="复制回答" />}
          {onRetry && message.keyProblem && (
            <Link href="/api-key" className={styles.action}>
              <Icon name="key" />
              填写 API key
            </Link>
          )}
          {onRetry && (status === "error" || status === "stopped") && (
            <button type="button" className={styles.action} onClick={onRetry}>
              <Icon name="retry" />
              重新回答
            </button>
          )}
          {answer?.kind === "research" && answer.points.length > 0 && (
            <button
              type="button"
              className={`${styles.action} ${styles.sourcesButton}`}
              aria-expanded={sourcesShown}
              onClick={() => onShowSources(sourcesShown ? undefined : message.id)}
            >
              <Icon name="book" />
              {citedSources(answer).length} 条法条
            </button>
          )}
        </div>
      )}
    </li>
  );
});

/** Hidden from screen readers: a number that keeps changing is noise there. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className={styles.elapsed} aria-hidden="true">
      {formatSeconds(now - since)}
    </span>
  );
}

/** While running, the last step is the one in progress. */
function Steps({ steps, running = false }: { steps: Step[]; running?: boolean }) {
  return (
    <ol className={styles.steps}>
      {steps.map((step, i) => (
        <li key={i} aria-current={running && i === steps.length - 1 ? "step" : undefined}>
          {describeStep(step)}
        </li>
      ))}
    </ol>
  );
}

function describeStep(step: Step): string {
  switch (step.name) {
    case "understand":
      return "理解问题";
    case "search": {
      const topics = step.queries.length > 0 ? `：${step.queries.join("；")}` : "";
      return `检索 ${step.asOf.join("、")} 有效的法条${topics}`;
    }
    case "analyze":
      return `阅读 ${step.articles} 条法条并分析`;
    case "verify":
      return "逐字核对引文";
    case "revise":
      return `有 ${step.problems} 处没有通过核对，正在修改`;
  }
}
