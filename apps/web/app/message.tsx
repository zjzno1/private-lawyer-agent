import type { Step } from "@pla/shared";
import { memo } from "react";
import type { UiMessage } from "../lib/use-chat";
import { Answer } from "./answer";
import styles from "./chat.module.css";

interface Props {
  message: UiMessage;
  /** Set on the last answer only. */
  onRetry?: (() => void) | undefined;
}

export const Message = memo(function Message({ message, onRetry }: Props) {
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
      {running && (steps.length === 0 ? <p className={styles.pending}>正在连接…</p> : <Steps steps={steps} running />)}
      {running && message.reconnecting && <p className={styles.note}>网络中断，正在重新连接，回答在服务器上继续进行…</p>}
      {answer && <Answer answer={answer} />}
      {answer?.kind === "research" && (
        <details className={styles.process}>
          <summary>检索过程（{steps.length} 步）</summary>
          <Steps steps={steps} />
        </details>
      )}
      {status === "stopped" && <p className={styles.note}>已停止生成。</p>}
      {status === "error" && (
        <p role="alert" className={styles.error}>
          {message.error}
        </p>
      )}
      {onRetry && (status === "error" || status === "stopped") && (
        <button type="button" className={styles.textButton} onClick={onRetry}>
          重新回答
        </button>
      )}
    </li>
  );
});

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
