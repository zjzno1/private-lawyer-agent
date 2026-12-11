const DIGITS = "零一二三四五六七八九";
const UNITS = [
  [1000, "千"],
  [100, "百"],
  [10, "十"],
] as const;

/** Formats 1-9999 the way statutes print it: 10 is "十" (not "一十"), 105 is "一百零五", 110 is "一百一十". */
export function formatChineseNumber(value: number): string {
  if (!Number.isInteger(value) || value < 1 || value > 9999) throw new RangeError(`Unsupported number: ${value}`);
  let rest = value;
  let out = "";
  let gap = false;
  for (const [unit, char] of UNITS) {
    const digit = Math.floor(rest / unit);
    rest %= unit;
    if (digit > 0) {
      out += (gap ? "零" : "") + DIGITS[digit] + char;
      gap = false;
    } else if (out) {
      gap = true;
    }
  }
  if (rest > 0) out += (gap ? "零" : "") + DIGITS[rest];
  return value < 20 ? out.replace(/^一十/, "十") : out;
}

/** Returns null unless `text` is exactly the canonical form of a number from 1 to 9999. */
export function parseChineseNumber(text: string): number | null {
  let total = 0;
  let digit = 0;
  for (const char of text) {
    const unit = UNITS.find(([, c]) => c === char)?.[0];
    if (unit) {
      total += (digit || 1) * unit;
      digit = 0;
    } else {
      const index = DIGITS.indexOf(char);
      if (index < 0) return null;
      digit = index;
    }
  }
  total += digit;
  // Formatting it back rejects malformed input such as "一二" or "百五" without a grammar for each case.
  return total >= 1 && total <= 9999 && formatChineseNumber(total) === text ? total : null;
}

export function formatArticleLabel(number: number): string {
  return `第${formatChineseNumber(number)}条`;
}

/** Accepts "第五百八十五条" and "第585条". Inserted articles ("第十条之一") are not supported and give null. */
export function parseArticleLabel(label: string): number | null {
  const body = /^第(.+)条$/.exec(label.trim())?.[1];
  if (!body) return null;
  if (/^[1-9]\d{0,3}$/.test(body)) return Number(body);
  return parseChineseNumber(body);
}
