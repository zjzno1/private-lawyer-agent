// 中文数字与阿拉伯数字互转，用于处理“第五百八十五条”这样的条文编号。
const DIGITS = "零一二三四五六七八九";
const UNITS = [
  [1000, "千"],
  [100, "百"],
  [10, "十"],
] as const;

/** 把 1-9999 转成法条中的写法：10 写作“十”（不是“一十”），105 写作“一百零五”，110 写作“一百一十”。 */
export function formatChineseNumber(value: number): string {
  if (!Number.isInteger(value) || value < 1 || value > 9999) throw new RangeError(`Unsupported number: ${value}`);
  let rest = value;
  let out = "";
  let gap = false;
  // 从高位到低位逐位处理。gap 记录中间是否跳过了 0，下一个非零位前面要补“零”。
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

/** 只有当 `text` 正好是 1 到 9999 的规范写法时才返回数字，否则返回 null。 */
export function parseChineseNumber(text: string): number | null {
  let total = 0;
  let digit = 0;
  // 遇到数字先记下，遇到单位就相乘并累加。单独的“十”前面没有数字，按 1 处理。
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
  // 再转回中文比较一次，就能排除“一二”“百五”这类错误写法，不用逐一编写语法规则。
  return total >= 1 && total <= 9999 && formatChineseNumber(total) === text ? total : null;
}

/** 585 → “第五百八十五条”。 */
export function formatArticleLabel(number: number): string {
  return `第${formatChineseNumber(number)}条`;
}

/** 接受“第五百八十五条”和“第585条”。不支持插入条文（“第十条之一”），返回 null。 */
export function parseArticleLabel(label: string): number | null {
  const body = /^第(.+)条$/.exec(label.trim())?.[1];
  if (!body) return null;
  if (/^[1-9]\d{0,3}$/.test(body)) return Number(body);
  return parseChineseNumber(body);
}
