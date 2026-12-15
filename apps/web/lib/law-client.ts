import { ApiErrorSchema, LawSearchResultSchema, type LawSearchQuery, type LawSearchResult } from "@pla/shared";
import { API_BASE_URL } from "./config";

/** Statute search is public, so unlike the chat no visitor token is sent. */
export async function searchLaws({ q, asOf }: LawSearchQuery, signal?: AbortSignal): Promise<LawSearchResult> {
  const params = new URLSearchParams({ q, ...(asOf ? { asOf } : {}) });
  const res = await fetch(`${API_BASE_URL}/api/v1/laws/search?${params}`, { signal });
  const body: unknown = await res.json().catch(() => undefined);
  if (res.ok) return LawSearchResultSchema.parse(body);
  const error = ApiErrorSchema.safeParse((body as { error?: unknown } | undefined)?.error);
  throw new Error(error.success ? error.data.message : `检索失败（HTTP ${res.status}）`);
}
