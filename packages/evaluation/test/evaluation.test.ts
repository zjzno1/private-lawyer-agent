import { readFile } from "node:fs/promises";
import type { Retriever } from "@pla/core/retrieval";
import { describe, expect, it } from "vitest";
import { readRetrievalCases, type RetrievalCase } from "../src/dataset";
import { evaluateRetrieval } from "../src/evaluate";
import { mean, recallAtK, reciprocalRank } from "../src/metrics";

describe("metrics", () => {
  it("computes recall within the first k results", () => {
    expect(recallAtK(["a", "b"], ["x", "a", "b"], 2)).toBe(0.5);
    expect(recallAtK(["a", "b"], ["x", "a", "b"], 3)).toBe(1);
    expect(recallAtK(["a"], [], 10)).toBe(0);
    expect(() => recallAtK([], ["a"], 10)).toThrow("cannot be scored");
  });

  it("computes the reciprocal rank of the first hit", () => {
    expect(reciprocalRank(["a", "b"], ["x", "b", "a"], 10)).toBe(0.5);
    expect(reciprocalRank(["a"], ["x", "a"], 1)).toBe(0);
    expect(mean([1, 0.5])).toBe(0.75);
    expect(mean([])).toBe(0);
  });
});

describe("evaluateRetrieval", () => {
  const cases = [
    { id: "1", query: "q1", expected: ["a"] },
    { id: "2", query: "q2", expected: ["a", "z"] },
  ].map((c) => ({ ...c, split: "dev", kind: "keyword", asOf: "2026-01-01" })) as RetrievalCase[];
  const returning = (ids: string[], degraded = false): Retriever => ({
    search: async () => ({ evidence: ids.map((id) => ({ id })) as never, degraded }),
  });

  it("averages per query and lists what is missing", async () => {
    expect(await evaluateRetrieval(returning(["x", "a"]), cases)).toMatchObject({
      cases: 2,
      recallAt10: 0.75,
      mrrAt10: 0.5,
      misses: [{ id: "2", query: "q2", missing: ["z"] }],
    });
  });

  it("scores an empty result as zero and refuses degraded runs", async () => {
    expect(await evaluateRetrieval(returning([]), cases)).toMatchObject({ recallAt10: 0, mrrAt10: 0 });
    await expect(evaluateRetrieval(returning(["a"], true), cases)).rejects.toThrow("embedding service failed");
  });
});

describe("retrieval dataset", () => {
  it("has unique queries whose expected articles exist and were in force", async () => {
    const cases = await readRetrievalCases();
    expect(cases.filter((c) => c.split === "test")).toHaveLength(40);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    expect(new Set(cases.map((c) => c.query)).size).toBe(cases.length);

    const data = new URL("../../../data/", import.meta.url);
    const sources = JSON.parse(await readFile(new URL("sources.json", data), "utf8")) as {
      version: { id: string; articleCount: number; effectiveFrom: string; effectiveTo: string | null };
    }[];
    const versions = new Map(sources.map((s) => [s.version.id, s.version]));
    for (const c of cases) {
      for (const id of c.expected) {
        const [versionId = "", number] = id.split(":");
        const version = versions.get(versionId);
        expect(version, `${c.id}: ${id}`).toBeDefined();
        expect(Number(number)).toBeLessThanOrEqual(version!.articleCount);
        expect(c.asOf >= version!.effectiveFrom && (!version!.effectiveTo || c.asOf < version!.effectiveTo), c.id).toBe(true);
      }
    }
  });
});
