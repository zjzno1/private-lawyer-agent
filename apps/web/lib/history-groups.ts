import type { ConversationSummary } from "@pla/shared";

export interface HistoryGroup {
  label: string;
  conversations: ConversationSummary[];
}

const DAY = 86_400_000;
// 当地时间当天零点的时间戳。
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** 根据距今天数得到分组名称。 */
function labelOf(updated: Date, now: Date): string {
  // 四舍五入，因为夏令时切换的那一天不是 24 小时。
  const days = Math.round((startOfDay(now) - startOfDay(updated)) / DAY);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 7) return "7 天内";
  if (days < 30) return "30 天内";
  return `${updated.getFullYear()}-${String(updated.getMonth() + 1).padStart(2, "0")}`;
}

/** 按当地时区的时间远近分组，并保持原有顺序（最近的在前）。 */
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

/** 按标题筛选，不区分大小写；没有输入时返回全部。 */
export function filterByTitle(conversations: ConversationSummary[], query: string): ConversationSummary[] {
  const needle = query.trim().toLowerCase();
  return needle ? conversations.filter((c) => c.title.toLowerCase().includes(needle)) : conversations;
}
