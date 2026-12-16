"use client";

import { useEffect, useState } from "react";
import styles from "./chat.module.css";
import { Icon } from "./icons";

type State = "idle" | "copied" | "failed";
const LABEL: Record<State, string> = { idle: "复制", copied: "已复制", failed: "复制失败" };

/** `text` is a function, so that it is only built when needed. */
export function CopyButton({ text, label }: { text: () => string; label: string }) {
  const [state, setState] = useState<State>("idle");

  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2_000);
    return () => clearTimeout(timer);
  }, [state]);

  async function copy() {
    try {
      // Missing on plain HTTP other than localhost; that throws and is reported like a refusal.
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
      {/* The button's own name stays the same, so the outcome is announced here. */}
      <span role="status" className={styles.srOnly}>
        {state !== "idle" && LABEL[state]}
      </span>
    </>
  );
}
