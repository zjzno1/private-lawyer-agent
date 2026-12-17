import { isCalendarDate } from "../law/index";

/** 从这一天起适用民法典，合同法同时废止。 */
const CIVIL_CODE_FROM = "2021-01-01";

/** 把年份或月份补全为当期的第一天；日期不存在时返回 undefined。 */
export function toDay(stated: string | null): string | undefined {
  if (!stated) return undefined;
  // 例如 "2019" → "2019-01-01"，"2019-06" → "2019-06-01"：先补上后缀，再截取前 10 个字符。
  const day = `${stated}-01-01`.slice(0, 10);
  return isCalendarDate(day) ? day : undefined;
}

/** 选定的检索日期，以及需要向用户说明的不确定之处。 */
export interface SearchDates {
  /** 通常是一天；事实跨越民法典施行前后时是两天。 */
  asOf: string[];
  caveat?: string;
}

/**
 * 决定按哪一天的法律检索。民法典如何适用于旧合同的规则不在收录范围内，所以这里不替用户下判断，
 * 而是两部法律都检索，并说明这一点。
 */
export function chooseSearchDates(contractDate: string | null, eventDate: string | null, today: string): SearchDates {
  // 未来的日期不可信，忽略。
  const past = (day: string | undefined) => (day && day <= today ? day : undefined);
  const contract = past(toDay(contractDate));
  const event = past(toDay(eventDate));

  // 合同订立于民法典施行之前。
  if (contract && contract < CIVIL_CODE_FROM) {
    // 争议发生在施行之后：两个时期都查。
    if (event && event >= CIVIL_CODE_FROM) {
      return {
        asOf: [contract, event],
        caveat:
          "合同成立于民法典施行（2021年1月1日）之前，争议发生在施行之后，适用哪部法律需要结合民法典时间效力的规定判断。本系统未收录该规定，因此同时列出了两个时期的条文。",
      };
    }
    // 只知道合同时间，不知道争议时间：查旧法，并提醒用户。
    if (!event) {
      return {
        asOf: [contract],
        caveat: "按合同成立时间检索了当时有效的法律。如果争议事实发生在2021年1月1日之后，可能适用民法典，结论需要重新核对。",
      };
    }
  }
  // 其他情况：优先用争议发生的时间，其次是合同时间，都没有就用今天。
  return { asOf: [event ?? contract ?? today] };
}
