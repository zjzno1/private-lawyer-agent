import type { ResearchAnswer, Source } from "@pla/shared";

/** Sources in the order in which the answer cites them, each once. */
export function citedSources(answer: ResearchAnswer): Source[] {
  const byId = new Map(answer.sources.map((s) => [s.id, s]));
  const ids = new Set(answer.points.flatMap((p) => p.citations.map((c) => c.sourceId)));
  return [...ids].flatMap((id) => byId.get(id) ?? []);
}

/** DOM id of the first citation of a source in an answer, the target of the side panel. */
export const citationId = (messageId: string, sourceId: string): string => `cite-${messageId}-${sourceId}`;

export const formatSeconds = (ms: number): string => `${(Math.max(0, ms) / 1000).toFixed(1)} 秒`;
