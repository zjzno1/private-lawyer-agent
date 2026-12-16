"use client";

import { ReadinessSchema } from "@pla/shared";
import { useEffect, useState } from "react";
import { API_BASE_URL } from "../lib/config";
import styles from "./shell.module.css";

type State = "loading" | "ok" | "degraded" | "unreachable";

const LABEL: Record<State, string> = {
  loading: "正在连接",
  ok: "服务正常",
  degraded: "部分服务不可用",
  unreachable: "无法连接服务",
};

/** Shows whether the API and its dependencies are reachable. */
export function ApiStatus() {
  const [state, setState] = useState<State>("loading");

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${API_BASE_URL}/ready`, { signal: controller.signal })
      .then(async (res) => {
        // /ready answers 503 with a valid body when degraded, so parse regardless of status.
        const parsed = ReadinessSchema.safeParse(await res.json());
        setState(parsed.success ? parsed.data.status : "unreachable");
      })
      .catch(() => {
        if (!controller.signal.aborted) setState("unreachable");
      });
    return () => controller.abort();
  }, []);

  return (
    <span role="status" className={styles.status} data-state={state}>
      {LABEL[state]}
    </span>
  );
}
