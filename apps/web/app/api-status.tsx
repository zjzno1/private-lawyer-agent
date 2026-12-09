"use client";

import { ReadinessSchema, type Readiness } from "@pla/shared";
import { useEffect, useState } from "react";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8787";

type State =
  | { kind: "loading" }
  | { kind: "ready"; data: Readiness }
  | { kind: "error"; message: string };

/** Shows whether the API and its dependencies are reachable. */
export function ApiStatus() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${API_BASE_URL}/ready`, { signal: controller.signal })
      .then(async (res) => {
        // /ready answers 503 with a valid body when degraded, so parse regardless of status.
        const parsed = ReadinessSchema.safeParse(await res.json());
        setState(
          parsed.success
            ? { kind: "ready", data: parsed.data }
            : { kind: "error", message: "Unexpected response from API" },
        );
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setState({ kind: "error", message: err instanceof Error ? err.message : String(err) });
      });
    return () => controller.abort();
  }, []);

  if (state.kind === "loading") return <p role="status">正在连接服务…</p>;
  if (state.kind === "error") return <p role="alert">无法连接服务：{state.message}</p>;
  return (
    <p role="status">
      服务状态：{state.data.status === "ok" ? "正常" : "部分不可用"}（数据库 {state.data.checks.db}，版本{" "}
      {state.data.version}）
    </p>
  );
}
