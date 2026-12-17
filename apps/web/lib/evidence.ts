import type { ResearchAnswer, Source } from "@pla/shared";

/** 按回答中引用的先后顺序排列来源，每条只出现一次。 */
export function citedSources(answer: ResearchAnswer): Source[] {
  const byId = new Map(answer.sources.map((s) => [s.id, s]));
  const ids = new Set(answer.points.flatMap((p) => p.citations.map((c) => c.sourceId)));
  return [...ids].flatMap((id) => byId.get(id) ?? []);
}

/** 回答中首次引用某条来源的 DOM id，侧边面板会跳转到那里。 */
export const citationId = (messageId: string, sourceId: string): string => `cite-${messageId}-${sourceId}`;

// 例如 12345 → “12.3 秒”。
export const formatSeconds = (ms: number): string => `${(Math.max(0, ms) / 1000).toFixed(1)} 秒`;
