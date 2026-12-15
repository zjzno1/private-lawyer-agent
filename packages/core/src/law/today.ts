/** True for an existing day written as "YYYY-MM-DD". `Date` alone accepts "2019-02-30" and rolls over to March. */
export function isCalendarDate(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day);
}

/** Today's date as "YYYY-MM-DD" in China, whatever time zone the server runs in. */
export function todayInChina(now = new Date()): string {
  // The Swedish locale happens to format dates as ISO 8601.
  return now.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
}
