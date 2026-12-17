export { isCalendarDate } from "@pla/shared";

/** 中国的今天，格式 "YYYY-MM-DD"，与服务器所在时区无关。 */
export function todayInChina(now = new Date()): string {
  // 瑞典语区域的日期格式正好是 ISO 8601。
  return now.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
}
