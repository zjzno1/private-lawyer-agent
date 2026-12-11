import { answerToText, type Answer } from "@pla/shared";
import { describe, expect, it } from "vitest";
import { splitAtQuote } from "../lib/highlight";

describe("splitAtQuote", () => {
  it("finds a quote and keeps the rest of the text unchanged", () => {
    expect(splitAtQuote("甲乙丙丁", "乙丙")).toEqual(["甲", "乙丙", "丁"]);
    expect(splitAtQuote("甲乙", "甲乙")).toEqual(["", "甲乙", ""]);
  });

  it("matches across a paragraph break and keeps the break", () => {
    expect(splitAtQuote("第一款。\n第二款。", "一款。第二")).toEqual(["第", "一款。\n第二", "款。"]);
  });

  it("returns undefined when there is nothing to highlight", () => {
    expect(splitAtQuote("甲乙", "丙")).toBeUndefined();
    expect(splitAtQuote("甲乙", " ")).toBeUndefined();
  });
});

describe("answerToText", () => {
  it("keeps citations in the history and leaves empty sections out", () => {
    const answer: Answer = {
      kind: "research",
      asOf: ["2026-12-11"],
      conclusion: "可以。",
      points: [{ text: "有上限。", citations: [{ sourceId: "a:1", label: "民法典第五百八十六条", quote: "不得超过百分之二十" }] }],
      suggestions: [],
      caveats: ["金额不明。"],
      sources: [],
    };
    expect(answerToText(answer)).toBe(
      "结论：可以。\n\n分析：\n- 有上限。（民法典第五百八十六条：“不得超过百分之二十”）\n\n注意：\n- 金额不明。",
    );
  });

  it("numbers clarification questions", () => {
    expect(answerToText({ kind: "clarification", questions: ["甲？", "乙？"] })).toBe("1. 甲？\n2. 乙？");
  });
});
