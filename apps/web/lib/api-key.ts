import { ApiKeySchema, ModelInfoSchema, type ModelInfo } from "@pla/shared";
import { useEffect, useState, useSyncExternalStore } from "react";
import { request } from "./chat-client";

const KEY = "llm-api-key";
const listeners = new Set<() => void>();
/** Used when storage is blocked; it then lasts until the page is closed. */
let fallback: string | undefined;

/** The visitor's own model API key. It is kept in this browser only and sent along with each question. */
export function getApiKey(): string | undefined {
  try {
    return localStorage.getItem(KEY) ?? fallback;
  } catch {
    return fallback;
  }
}

/** Saves the key, or removes it if `undefined`. Returns false if it cannot be a key. */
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
  // Other tabs.
  window.addEventListener("storage", notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", notify);
  };
}

export const useApiKey = (): string | undefined => useSyncExternalStore(subscribe, getApiKey, () => undefined);

/** Undefined until known, or if the API cannot be reached. */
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
