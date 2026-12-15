export { isCalendarDate } from "@pla/shared";

/** Today's date as "YYYY-MM-DD" in China, whatever time zone the server runs in. */
export function todayInChina(now = new Date()): string {
  // The Swedish locale happens to format dates as ISO 8601.
  return now.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
}
