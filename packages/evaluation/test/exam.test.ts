import type { Agent, AgentEvent } from "@pla/core/agent";
import { FakeProvider, LLMError, type Usage } from "@pla/core/llm";
import type { Evidence, Retriever } from "@pla/core/retrieval";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  agentContestant,
  checkQuotes,
  closedBookContestant,
  ExamCaseSchema,
  formatQuestion,
  judge,
  missingArticles,
  parseChoice,
  readExamCases,
  runExam,
  type Contestant,
  type ExamCase,
} from "../src/exam";
import { percentile, wilsonInterval } from "../src/metrics";

const TEXT = "定金的数额由当事人约定；但是，不得超过主合同标的额的百分之二十。";
const testCase: ExamCase = {
  id: "q1",
  split: "dev",
  topic: "合同",
  asOf: "2026-12-01",
  question: "关于定金，下列哪些说法正确？",
  options: { A: "可以约定", B: "没有上限", C: "上限是百分之二十", D: "必须登记" },
  answer: ["A", "C"],
  expected: ["civil-code-2020:586"],
};

/** Knows article 586 only. */
const retriever: Retriever = {
  async search({ query }) {
    const cited = /第(586|五百八十六)条/.test(query);
    const article = { id: "civil-code-2020:586", text: TEXT, match: { cited } } as Evidence;
    return { evidence: [article], degraded: false };
  },
};
const usage = { estimatedCostUsd: 0.001 } as Usage;
const agentSaying = (event: Omit<Extract<AgentEvent, { type: "answer" }>, "type" | "usage">) => (): Agent => ({
  version: "test",
  async *run() {
    yield { type: "step", step: { name: "understand" } };
    yield { type: "answer", usage, ...event };
  },
});
const research = (conclusion: string) => ({
  kind: "research" as const,
  asOf: [testCase.asOf],
  conclusion,
  points: [{ text: "有上限。", citations: [{ sourceId: "civil-code-2020:586", label: "民法典第五百八十六条", quote: "不得超过主合同标的额的百分之二十" }] }],
  suggestions: [],
  caveats: [],
  sources: [],
});

describe("parseChoice", () => {
  it.each([
    ["定金有上限。应选：AC", "AC"],
    ["应选：C、A。", "AC"],
    ["应选: B 和 D", "BD"],
    ["A项错误。应选A", "A"],
    ["应选：A。更正后，应选：B", "B"],
    ["应选：AA", "A"],
  ])("reads %s", (text, expected) => {
    expect(parseChoice(text)).toBe(expected);
  });

  it.each(["A和C正确。", "无法判断。", "应选：无", ""])("does not guess from %j", (text) => {
    expect(parseChoice(text)).toBeUndefined();
  });
});

describe("judge", () => {
  it("demands every option and no other", () => {
    expect(judge(testCase, "AC")).toBe("correct");
    expect(judge(testCase, "A")).toBe("wrong_analysis");
    expect(judge(testCase, "ABC")).toBe("wrong_analysis");
  });

  it("blames the search only when a needed article is missing", () => {
    expect(judge(testCase, "B", ["civil-code-2020:586"])).toBe("missing_evidence");
    expect(judge(testCase, "AC", ["civil-code-2020:586"])).toBe("correct");
    expect(judge(testCase, undefined, ["civil-code-2020:586"])).toBe("no_answer");
  });
});

describe("missingArticles", () => {
  it("accepts any one of the alternatives separated by |", () => {
    const expected = ["civil-code-2020:564|contract-law-1999:95", "civil-code-2020:565"];
    expect(missingArticles(expected, ["contract-law-1999:95", "civil-code-2020:565"])).toEqual([]);
    expect(missingArticles(expected, ["civil-code-2020:564", "contract-law-1999:95"])).toEqual(["civil-code-2020:565"]);
    expect(missingArticles(expected, [])).toEqual(expected);
  });

  it("does not match a prefix of another article", () => {
    expect(missingArticles(["civil-code-2020:56"], ["civil-code-2020:564"])).toEqual(["civil-code-2020:56"]);
  });
});

it("formatQuestion shows every option but not the answer", () => {
  const text = formatQuestion({ ...testCase, answer: ["D"] });
  expect(text).toContain("B: 没有上限");
  expect(text).toBe(formatQuestion(testCase));
});

it("formatQuestion states the question type as the exam paper does, and keeps the old wording without one", () => {
  expect(formatQuestion({ ...testCase, kind: "single" })).toContain("本题为单项选择题，只有一个正确答案。");
  expect(formatQuestion({ ...testCase, kind: "multiple" })).toContain("至少有两个正确答案");
  expect(formatQuestion({ ...testCase, kind: "indefinite" })).toContain("至少有一个正确答案");
  // Earlier reports were made with this text; questions without a type must still read the same.
  expect(formatQuestion(testCase)).toContain("可能只有一项符合题目要求，也可能有多项。");
  expect(ExamCaseSchema.safeParse({ ...testCase, kind: "several" }).success).toBe(false);
});

describe("checkQuotes", () => {
  it("separates exact, altered and unknown quotes", async () => {
    const quotes = [
      { label: "民法典第586条", quote: "不得超过主合同 标的额的百分之二十" },
      { label: "民法典第586条", quote: "不得超过主合同标的额的百分之三十" },
      { label: "民法典第586条", quote: " " },
      { label: "担保法第九十一条", quote: "定金的数额由当事人约定" },
    ];
    expect(await checkQuotes(quotes, retriever, testCase.asOf)).toEqual({ total: 4, exact: 1, altered: 2, unknown: 1 });
  });
});

describe("agentContestant", () => {
  const ask = (event: Parameters<typeof agentSaying>[0]) => agentContestant(agentSaying(event), retriever)(testCase);

  it("reports the choice, the quotes and what was not retrieved", async () => {
    const result = await ask({ answer: research("上限为百分之二十。应选：AC"), evidenceIds: [] });
    expect(result).toMatchObject({ choice: "AC", quotes: { total: 1, exact: 1 }, missing: ["civil-code-2020:586"], costUsd: 0.001 });
    expect((await ask({ answer: research("应选：AC"), evidenceIds: ["civil-code-2020:586"] })).missing).toEqual([]);
  });

  it("counts the old law in force at the time as found", async () => {
    const oldCase = { ...testCase, expected: ["civil-code-2020:586|guarantee-law-1995:90"] };
    const result = await agentContestant(agentSaying({ answer: research("应选：B"), evidenceIds: ["guarantee-law-1995:90"] }), retriever)(oldCase);
    expect(result.missing).toEqual([]);
  });

  it("counts asking back or declining as no answer", async () => {
    const result = await ask({ answer: { kind: "clarification", questions: ["应选：A 吗？"] }, evidenceIds: [] });
    expect(result.choice).toBeUndefined();
  });

  it("keeps the time and cost of each step", async () => {
    const traced = (): Agent => ({
      version: "test",
      async *run(_turns, { trace } = {}) {
        trace?.begin("analyze").end();
        yield { type: "answer", usage, answer: research("应选：AC"), evidenceIds: [] };
      },
    });
    const result = await agentContestant(traced, retriever)(testCase);
    expect(result.spans?.map((s) => s.name)).toEqual(["analyze"]);
  });

  it("keeps the steps of a run that failed, so a timeout can be explained", async () => {
    const stuck = (): Agent => ({
      version: "test",
      // eslint-disable-next-line require-yield
      async *run(_turns, { trace } = {}) {
        trace?.begin("analyze").end(new Error("late"));
        throw new Error("No answer within 180000 ms");
      },
    });
    const results = await runExam(agentContestant(stuck, retriever), [testCase]);
    expect(results[0]).toMatchObject({ outcome: "error", text: "Error: No answer within 180000 ms" });
    expect(results[0]?.spans?.map((s) => s.name)).toEqual(["analyze"]);
  });

  it("answers as of the day of the question", async () => {
    const days: string[] = [];
    const create = (asOf: string) => (days.push(asOf), agentSaying({ answer: research("应选：A"), evidenceIds: [] })());
    await agentContestant(create, retriever)({ ...testCase, asOf: "2015-06-01" });
    expect(days).toEqual(["2015-06-01"]);
  });
});

it("closedBookContestant asks the same question without any statute text", async () => {
  const reply = JSON.stringify({
    points: [{ text: "有上限。", citations: [{ law: "民法典", article: 586, quote: "定金不得超过百分之二十" }] }],
    conclusion: "应选：AC",
  });
  const llm = new FakeProvider([reply]);
  const result = await closedBookContestant(llm, retriever)(testCase);
  expect(result).toMatchObject({ choice: "AC", quotes: { total: 1, altered: 1 } });
  // Same thinking budget as the agent, so that only the retrieval differs.
  expect(llm.requests[0]).toMatchObject({ thinking: "high", maxTokens: 20_000, timeoutMs: 180_000 });
  const sent = JSON.stringify(llm.requests[0]?.messages);
  expect(sent).toContain("上限是百分之二十");
  expect(sent).not.toContain(TEXT);
});

describe("runExam", () => {
  const cases = Array.from({ length: 7 }, (_, i) => ({ ...testCase, id: `q${i}` }));
  const right = { choice: "AC", quotes: { total: 0, exact: 0, altered: 0, unknown: 0 }, costUsd: 0, text: "" };

  it("keeps the order, respects the concurrency and survives a failure", async () => {
    let running = 0;
    let most = 0;
    const contestant: Contestant = async (c) => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, c.id === "q0" ? 20 : 2));
      running--;
      if (c.id === "q3") throw new Error("busy");
      return right;
    };
    const results = await runExam(contestant, cases, { concurrency: 2 });
    expect(results.map((r) => r.id)).toEqual(cases.map((c) => c.id));
    expect(results.map((r) => r.outcome)).toEqual(["correct", "correct", "correct", "error", "correct", "correct", "correct"]);
    expect(results[3]?.text).toContain("busy");
    expect(most).toBe(2);
  });

  it.each(["insufficient_balance", "auth"] as const)("stops at once on %s instead of scoring it", async (code) => {
    let asked = 0;
    const contestant: Contestant = async () => {
      asked++;
      throw new LLMError(code, "refused");
    };
    await expect(runExam(contestant, cases, { concurrency: 2 })).rejects.toMatchObject({ code });
    expect(asked).toBe(2);
  });

  it("records a rate limit like any other failed question", async () => {
    const contestant: Contestant = async () => {
      throw new LLMError("rate_limit", "slow down");
    };
    const results = await runExam(contestant, cases);
    expect(results.every((r) => r.outcome === "error")).toBe(true);
  });
});

describe("readExamCases", () => {
  const load = async (...cases: object[]) => {
    const file = join(await mkdtemp(join(tmpdir(), "exam-")), "questions.jsonl");
    await writeFile(file, cases.map((c) => JSON.stringify(c)).join("\n") + "\n");
    return readExamCases(file);
  };

  it("reads valid questions and rejects broken ones", async () => {
    expect(await load(testCase)).toEqual([testCase]);
    await expect(load(testCase, testCase)).rejects.toThrow("unique");
    await expect(load({ ...testCase, answer: [] })).rejects.toThrow();
    await expect(load({ ...testCase, answer: ["E"] })).rejects.toThrow();
    await expect(load({ ...testCase, options: { A: "甲" } })).rejects.toThrow();
    expect(await load({ ...testCase, expected: ["civil-code-2020:586|guarantee-law-1995:90"] })).toHaveLength(1);
    await expect(load({ ...testCase, expected: ["civil-code-2020:586|"] })).rejects.toThrow("alternatives");
    await expect(load({ ...testCase, expected: ["民法典586"] })).rejects.toThrow();
  });
});

describe("statistics", () => {
  it("wilsonInterval matches known values and stays within 0 and 1", () => {
    const [low, high] = wilsonInterval(43, 50);
    expect(low).toBeCloseTo(0.738, 2);
    expect(high).toBeCloseTo(0.93, 2);
    expect(wilsonInterval(3, 3)[0]).toBeCloseTo(0.438, 2);
    expect(wilsonInterval(3, 3)[1]).toBe(1);
    expect(wilsonInterval(0, 3)[0]).toBe(0);
    expect(() => wilsonInterval(0, 0)).toThrow();
  });

  it("percentile uses the nearest rank", () => {
    expect(percentile([3, 1, 2, 4], 0.5)).toBe(2);
    expect(percentile([3, 1, 2, 4], 0.95)).toBe(4);
    expect(percentile([], 0.5)).toBe(0);
  });
});
