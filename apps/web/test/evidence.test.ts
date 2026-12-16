import type { ResearchAnswer, Source } from "@pla/shared";
import { describe, expect, it } from "vitest";
import { citedSources, formatSeconds } from "../lib/evidence";

const source = (id: string): Source => ({
  id,
  label: id,
  lawTitle: "",
  documentNumber: "",
  path: [],
  text: "",
  effectiveFrom: "2021-01-01",
  effectiveTo: null,
  sourceUrl: "",
});

/** One point per group of cited source ids. */
const research = (sources: string[], ...points: string[][]): ResearchAnswer => ({
  kind: "research",
  asOf: [],
  conclusion: "",
  points: points.map((ids) => ({ text: "", citations: ids.map((sourceId) => ({ sourceId, label: "", quote: "" })) })),
  suggestions: [],
  caveats: [],
  sources: sources.map(source),
});

describe("citedSources", () => {
  it("lists each source once, in the order of citation", () => {
    const answer = research(["a", "b", "c"], ["b", "a"], ["b", "c"]);
    expect(citedSources(answer).map((s) => s.id)).toEqual(["b", "a", "c"]);
  });

  it("leaves out a citation whose source is missing, and handles an answer without points", () => {
    expect(citedSources(research(["a"], ["x", "a"])).map((s) => s.id)).toEqual(["a"]);
    expect(citedSources(research([]))).toEqual([]);
  });
});

describe("formatSeconds", () => {
  it.each([
    [0, "0.0 秒"],
    [-500, "0.0 秒"],
    [1_840, "1.8 秒"],
    [92_400, "92.4 秒"],
  ])("%i ms", (ms, text) => expect(formatSeconds(ms)).toBe(text));
});
