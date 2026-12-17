import { ApiKeySchema, ModelInfoSchema, type ModelInfo } from "@pla/shared";
import { useEffect, useState, useSyncExternalStore } from "react";
import { request } from "./chat-client";

const KEY = "llm-api-key";
const listeners = new Set<() => void>();
/** 浏览器禁止存储时使用，关闭页面后就没了。 */
let fallback: string | undefined;

/** 访客自己的模型 API key。只保存在这个浏览器里，随每个问题一起发送。 */
export function getApiKey(): string | undefined {
  try {
    return localStorage.getItem(KEY) ?? fallback;
  } catch {
    return fallback;
  }
}

/** 保存密钥，传 `undefined` 则删除。不像密钥时返回 false。 */
export function setApiKey(value: string | undefined): boolean {
  const parsed = ApiKeySchema.optional().safeParse(value);
  if (!parsed.success) return false;
  fallback = undefined;
  try {
    if (parsed.data) localStorage.setItem(KEY, parsed.data);
    else localStorage.removeItem(KEY);
  } catch {
    fallback = parsed.data;
  }
  for (const notify of listeners) notify();
  return true;
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  // 其他标签页的修改。
  window.addEventListener("storage", notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", notify);
  };
}

export const useApiKey = (): string | undefined => useSyncExternalStore(subscribe, getApiKey, () => undefined);

/** 还没拿到结果、或连不上 API 时为 undefined。 */
export function useModelInfo(): ModelInfo | undefined {
  const [info, setInfo] = useState<ModelInfo>();
  useEffect(() => {
    const controller = new AbortController();
    request("/model", { signal: controller.signal })
      .then(async (res) => setInfo(ModelInfoSchema.parse(await res.json())))
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  return info;
}
