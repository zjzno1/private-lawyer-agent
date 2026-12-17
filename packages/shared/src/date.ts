/** 是否为真实存在、格式为 "YYYY-MM-DD" 的日期。单用 `Date` 的话，"2019-02-30" 也会被接受，并顺延到三月。 */
export function isCalendarDate(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const parsed = new Date(`${day}T00:00:00Z`);
  // 转换后再转回来比较：日期被顺延过，就和原文对不上。
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day);
}
