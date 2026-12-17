"use client";

import { useEffect, useState } from "react";
import styles from "./chat.module.css";
import { Icon } from "./icons";

type State = "idle" | "copied" | "failed";
const LABEL: Record<State, string> = { idle: "复制", copied: "已复制", failed: "复制失败" };

/** `text` 是函数，只有在需要时才生成文本。 */
export function CopyButton({ text, label }: { text: () => string; label: string }) {
  const [state, setState] = useState<State>("idle");

  // 两秒后恢复为“复制”。
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2_000);
    return () => clearTimeout(timer);
  }, [state]);

  async function copy() {
    try {
      // 在 localhost 以外的纯 HTTP 页面上没有这个接口；此时会抛出异常，与被拒绝同样处理。
      await navigator.clipboard.writeText(text());
      setState("copied");
    } catch {
      setState("failed");
    }
  }

  return (
    <>
      <button type="button" className={styles.action} aria-label={label} onClick={() => void copy()}>
        <Icon name={state === "copied" ? "check" : state === "failed" ? "alert" : "copy"} />
        {LABEL[state]}
      </button>
      {/* 按钮本身的名称保持不变，所以在这里播报结果。 */}
      <span role="status" className={styles.srOnly}>
        {state !== "idle" && LABEL[state]}
      </span>
    </>
  );
}
