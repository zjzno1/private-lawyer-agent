import { describe, expect, it } from "vitest";
import { formatArticleLabel, formatChineseNumber, parseArticleLabel, parseChineseNumber } from "../src/law/index";

describe("Chinese numbers", () => {
  it.each([
    [1, "一"],
    [10, "十"],
    [12, "十二"],
    [20, "二十"],
    [100, "一百"],
    [105, "一百零五"],
    [110, "一百一十"],
    [111, "一百一十一"],
    [1000, "一千"],
    [1005, "一千零五"],
    [1010, "一千零一十"],
    [1260, "一千二百六十"],
    [9999, "九千九百九十九"],
  ])("formats %i as %s", (value, text) => {
    expect(formatChineseNumber(value)).toBe(text);
    expect(parseChineseNumber(text)).toBe(value);
  });

  it("round-trips every number up to 2000", () => {
    for (let n = 1; n <= 2000; n++) expect(parseChineseNumber(formatChineseNumber(n))).toBe(n);
  });

  it.each(["", "零", "一十", "一二", "百五", "一百五", "十百", "5", "一百〇五"])("rejects %j", (text) => {
    expect(parseChineseNumber(text)).toBeNull();
  });

  it("rejects numbers it cannot format", () => {
    for (const n of [0, -1, 1.5, 10_000]) expect(() => formatChineseNumber(n)).toThrow(RangeError);
  });
});

describe("article labels", () => {
  it("accepts Chinese and Arabic numerals", () => {
    expect(parseArticleLabel("第五百八十五条")).toBe(585);
    expect(parseArticleLabel(" 第585条 ")).toBe(585);
    expect(formatArticleLabel(585)).toBe("第五百八十五条");
  });

  it.each(["第条", "585", "第0条", "第十条之一", "第八章", "民法典第十条"])("rejects %j", (label) => {
    expect(parseArticleLabel(label)).toBeNull();
  });
});
