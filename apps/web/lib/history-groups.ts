import type { ConversationSummary } from "@pla/shared";

export interface HistoryGroup {
  label: string;
  conversations: ConversationSummary[];
}

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

function labelOf(updated: Date, now: Date): string {
  // Rounded, because a day with a clock change is not 24 hours long.
  const days = Math.round((startOfDay(now) - startOfDay(updated)) / DAY);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 7) return "7 天内";
  if (days < 30) return "30 天内";
  return `${updated.getFullYear()}-${String(updated.getMonth() + 1).padStart(2, "0")}`;
}

/** Groups by age in the local time zone and keeps the order, which is most recent first. */
export function groupByAge(conversations: ConversationSummary[], now = new Date()): HistoryGroup[] {
  const groups: HistoryGroup[] = [];
  for (const conversation of conversations) {
    const label = labelOf(new Date(conversation.updatedAt), now);
    const last = groups.at(-1);
    if (last?.label === label) last.conversations.push(conversation);
    else groups.push({ label, conversations: [conversation] });
  }
  return groups;
}

export function filterByTitle(conversations: ConversationSummary[], query: string): ConversationSummary[] {
  const needle = query.trim().toLowerCase();
  return needle ? conversations.filter((c) => c.title.toLowerCase().includes(needle)) : conversations;
}
