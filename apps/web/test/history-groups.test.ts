import { describe, expect, it } from "vitest";
import { filterByTitle, groupByAge } from "../lib/history-groups";

// Local times, because the groups follow the reader's days.
const now = new Date(2026, 11, 16, 0, 30);
const at = (title: string, ...date: [number, number, number, number?]) => ({
  id: title,
  title,
  updatedAt: new Date(date[0], date[1] - 1, date[2], date[3] ?? 12).toISOString(),
});

describe("groupByAge", () => {
  it("groups by calendar day, not by elapsed hours, and keeps the order", () => {
    const groups = groupByAge(
      [
        at("a", 2026, 12, 16, 0),
        at("b", 2026, 12, 15, 23),
        at("c", 2026, 12, 14),
        at("d", 2026, 12, 10),
        at("e", 2026, 12, 9),
        at("f", 2026, 11, 17),
        at("g", 2026, 11, 16),
        at("h", 2026, 11, 1),
        at("i", 2025, 11, 1),
      ],
      now,
    );
    expect(groups.map((g) => [g.label, g.conversations.map((c) => c.title).join("")])).toEqual([
      ["今天", "a"],
      ["昨天", "b"],
      ["7 天内", "cd"],
      ["30 天内", "ef"],
      ["2026-11", "gh"],
      ["2025-11", "i"],
    ]);
  });

  it("counts a time slightly ahead of this clock as today, and handles an empty list", () => {
    expect(groupByAge([at("a", 2026, 12, 17)], now)[0]?.label).toBe("今天");
    expect(groupByAge([], now)).toEqual([]);
  });
});

describe("filterByTitle", () => {
  const list = [at("违约金 ABC", 2026, 12, 16), at("定金", 2026, 12, 16)];
  it("ignores case and surrounding spaces", () => {
    expect(filterByTitle(list, " abc ").map((c) => c.title)).toEqual(["违约金 ABC"]);
    expect(filterByTitle(list, "没有")).toEqual([]);
  });
  it("shows everything without a query", () => expect(filterByTitle(list, "  ")).toBe(list));
});
