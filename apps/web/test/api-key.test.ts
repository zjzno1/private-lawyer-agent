import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getApiKey, setApiKey } from "../lib/api-key";
import { streamChat } from "../lib/chat-client";

const KEY = "sk-visitor-0123456789";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
afterEach(() => {
  setApiKey(undefined);
  vi.unstubAllGlobals();
});

describe("setApiKey", () => {
  it("trims, replaces and removes the key", () => {
    expect(getApiKey()).toBeUndefined();
    expect(setApiKey(`  ${KEY}\n`)).toBe(true);
    expect(getApiKey()).toBe(KEY);
    expect(setApiKey(undefined)).toBe(true);
    expect(getApiKey()).toBeUndefined();
  });

  it.each(["", "short", "sk-含有中文-0123456789", "sk with spaces 0123"])("keeps the old key when given %j", (bad) => {
    setApiKey(KEY);
    expect(setApiKey(bad)).toBe(false);
    expect(getApiKey()).toBe(KEY);
  });

  it("keeps the key for this page when storage is blocked", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(setApiKey(KEY)).toBe(true);
    expect(getApiKey()).toBe(KEY);
  });
});

describe("streamChat", () => {
  async function headersWith(apiKey?: string): Promise<Headers> {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('data: {"type":"done"}\n\n'));
    vi.stubGlobal("fetch", fetch);
    for await (const _ of streamChat({ content: "问题" }, new AbortController().signal, apiKey));
    return new Headers(fetch.mock.calls[0]![1].headers);
  }

  it("sends the key only if there is one", async () => {
    expect((await headersWith(KEY)).get("X-LLM-API-Key")).toBe(KEY);
    expect((await headersWith()).has("X-LLM-API-Key")).toBe(false);
  });
});
