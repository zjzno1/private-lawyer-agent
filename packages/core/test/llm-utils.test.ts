import { describe, expect, it } from "vitest";
import { parseRetryAfter } from "../src/llm/errors";
import { estimateCostUsd, isPeak } from "../src/llm/pricing";
import { backoffMs } from "../src/llm/retry";

describe("pricing", () => {
  const tokens = { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 1_000_000 };

  it("bills cached and uncached input separately, at half price off-peak", () => {
    const peak = 0.6 * 0.3 + 0.4 * 0.006 + 1.2;
    expect(estimateCostUsd("deepseek-flash", tokens, new Date("2026-12-11T02:00:00Z"))).toBeCloseTo(peak, 6);
    expect(estimateCostUsd("deepseek-flash", tokens, new Date("2026-12-11T12:00:00Z"))).toBeCloseTo(peak / 2, 6);
  });

  it("returns null for models without a known price", () => {
    expect(estimateCostUsd("unknown", tokens, new Date())).toBeNull();
  });

  it.each([
    ["2026-12-11T01:00:00Z", true],
    ["2026-12-11T04:00:00Z", false],
    ["2026-12-11T09:59:59Z", true],
    ["2026-12-11T10:00:00Z", false],
    ["2026-12-12T02:00:00Z", false],
  ])("isPeak(%s) is %s", (at, expected) => expect(isPeak(new Date(at))).toBe(expected));
});

describe("retry helpers", () => {
  it("parses both Retry-After formats and ignores garbage", () => {
    const now = Date.parse("2026-12-11T00:00:00Z");
    expect(parseRetryAfter("2")).toBe(2000);
    expect(parseRetryAfter("Fri, 11 Dec 2026 00:00:05 GMT", now)).toBe(5000);
    expect(parseRetryAfter("Thu, 10 Dec 2026 00:00:00 GMT", now)).toBe(0);
    expect(parseRetryAfter("soon")).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });

  it("grows exponentially up to the cap", () => {
    const max = () => 1;
    expect([0, 1, 2, 10].map((n) => backoffMs(n, max))).toEqual([500, 1000, 2000, 8000]);
    expect(backoffMs(3, () => 0)).toBe(0);
  });
});
