/** From this day the Civil Code applies and the Contract Law does not. */
const CIVIL_CODE_FROM = "2021-01-01";

/** Expands a year or month to its first day; returns undefined for dates that do not exist. */
export function toDay(stated: string | null): string | undefined {
  if (!stated) return undefined;
  const day = `${stated}-01-01`.slice(0, 10);
  const parsed = new Date(`${day}T00:00:00Z`);
  // Date accepts "2019-02-30" and rolls over to March, so compare with the input.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day) ? day : undefined;
}

export interface SearchDates {
  /** One day, or two when the facts fall on both sides of the change to the Civil Code. */
  asOf: string[];
  caveat?: string;
}

/**
 * Decides which day's law to search. The rules on how the Civil Code applies to older contracts are not
 * part of the stored statutes, so instead of deciding that question this searches both laws and says so.
 */
export function chooseSearchDates(contractDate: string | null, eventDate: string | null, today: string): SearchDates {
  const past = (day: string | undefined) => (day && day <= today ? day : undefined);
  const contract = past(toDay(contractDate));
  const event = past(toDay(eventDate));

  if (contract && contract < CIVIL_CODE_FROM) {
    if (event && event >= CIVIL_CODE_FROM) {
      return {
        asOf: [contract, event],
        caveat:
          "合同成立于民法典施行（2021年1月1日）之前，争议发生在施行之后，适用哪部法律需要结合民法典时间效力的规定判断。本系统未收录该规定，因此同时列出了两个时期的条文。",
      };
    }
    if (!event) {
      return {
        asOf: [contract],
        caveat: "按合同成立时间检索了当时有效的法律。如果争议事实发生在2021年1月1日之后，可能适用民法典，结论需要重新核对。",
      };
    }
  }
  return { asOf: [event ?? contract ?? today] };
}
