import { ANSWER_BUDGET, RunTrace, type Agent, type AgentEvent } from "@pla/core/agent";
import { LLMError, structuredOutput, type LLMProvider } from "@pla/core/llm";
import { verifyQuote, type Retriever } from "@pla/core/retrieval";
import type { NodeSpan } from "@pla/shared";
import { readFile } from "node:fs/promises";
import { z } from "zod";

const Letter = z.enum(["A", "B", "C", "D"]);
const ARTICLE_ID = /^[a-z0-9-]+:\d+$/;

/** 一道选择题，正确选项可能有一个或多个。 */
export const ExamCaseSchema = z.object({
  id: z.string().min(1),
  /** 只能在 "dev" 上调优；"test" 用于报告结果。 */
  split: z.enum(["dev", "test"]),
  topic: z.string().min(1),
  /** 按哪一天的法律作答。 */
  asOf: z.iso.date(),
  question: z.string().min(1),
  options: z.object({ A: z.string().min(1), B: z.string().min(1), C: z.string().min(1), D: z.string().min(1) }),
  answer: z.array(Letter).min(1),
  /** 试卷上印的题型。真实考生知道题型，所以两个参赛者也会知道。不确定时省略，例如考生回忆的题目。 */
  kind: z.enum(["single", "multiple", "indefinite"]).optional(),
  /**
   * 正确答案所依据的条文。"a|b" 表示两者都可以：Agent 会选择事件发生时有效的法律，所以 2005
   * 年的题目可能依据合同法，而不是民法典来回答。
   */
  expected: z
    .array(z.string().refine((entry) => entry.split("|").every((id) => ARTICLE_ID.test(id)), "Expected \"law-version:number\", alternatives separated by |"))
    .min(1),
});
export type ExamCase = z.infer<typeof ExamCaseSchema>;

/** 读取并校验题目，id 不能重复。 */
export async function readExamCases(file: string): Promise<ExamCase[]> {
  const lines = (await readFile(file, "utf8")).split("\n").filter((l) => l.trim());
  const cases = lines.map((line) => ExamCaseSchema.parse(JSON.parse(line)));
  if (new Set(cases.map((c) => c.id)).size !== cases.length) throw new Error("Question ids must be unique");
  return cases;
}

/** 两个参赛者得到完全相同的文字，其中绝不包含答案。 */
export function formatQuestion({ question, options, kind }: ExamCase): string {
  const lines = Object.entries(options).map(([letter, text]) => `${letter}: ${text}`);
  return `${question}\n${lines.join("\n")}\n\n请逐项判断各选项，并在结论的最后写明答案，格式为“应选：”加选项字母。${KIND_NOTE[kind ?? "unknown"]}`;
}

/** 措辞与试卷一致。 */
const KIND_NOTE = {
  single: "本题为单项选择题，只有一个正确答案。",
  multiple: "本题为多项选择题，至少有两个正确答案。",
  indefinite: "本题为不定项选择题，至少有一个正确答案。",
  unknown: "可能只有一项符合题目要求，也可能有多项。",
} as const;

/** 读取最后一个“应选：”后面的字母；没有明确给出答案时返回 undefined。 */
export function parseChoice(text: string): string | undefined {
  const last = [...text.matchAll(/应选[：:\s]*([A-D](?:[、,，和\s]*[A-D])*)/g)].at(-1)?.[1];
  return last ? normalize(last.match(/[A-D]/g)!) : undefined;
}

// 去重并排序，这样 "BA" 和 "AB" 视为相同的答案。
const normalize = (letters: readonly string[]) => [...new Set(letters)].sort().join("");

/**
 * - "no_answer"：没有给出选项，例如 Agent 追问了，或者没有展示分析
 * - "missing_evidence"：答案所依据的条文没有检索到，是检索的问题
 * - "wrong_analysis"：需要的条文都有，结论仍然错误
 */
export type Outcome = "correct" | "no_answer" | "missing_evidence" | "wrong_analysis" | "error";

export interface QuoteCheck {
  total: number;
  /** 与所标明的条文逐字一致。 */
  exact: number;
  /** 所标明的条文存在，但不包含这些文字。 */
  altered: number;
  /** 标明的法律或条文没有收录，无法判断。 */
  unknown: number;
}

export interface ExamResult {
  id: string;
  outcome: Outcome;
  choice?: string;
  quotes: QuoteCheck;
  /** 应该检索到却没有检索到的条文；只有 Agent 才有这项数据。 */
  missing?: string[];
  seconds: number;
  costUsd: number | null;
  /** 完整的回答，供事后阅读。 */
  text: string;
  /** Agent 每一步的时间、token 和费用；只有 Agent 才有这项数据。 */
  spans?: NodeSpan[];
}

// 参赛者：输入一道题，返回作答情况。Agent 和闭卷模型都实现这个接口，因此可以直接比较。
export type Contestant = (testCase: ExamCase) => Promise<Omit<ExamResult, "id" | "seconds" | "outcome">>;

/** 没有检索到的条文；有多个可选条文时，全部没检索到才算。 */
export function missingArticles(expected: readonly string[], retrieved: readonly string[]): string[] {
  return expected.filter((entry) => !entry.split("|").some((id) => retrieved.includes(id)));
}

/** 判断一道题的结果，并区分错误的原因是检索还是分析。 */
export function judge(testCase: ExamCase, choice: string | undefined, missing: readonly string[] = []): Outcome {
  if (!choice) return "no_answer";
  if (choice === normalize(testCase.answer)) return "correct";
  return missing.length > 0 ? "missing_evidence" : "wrong_analysis";
}

const NO_QUOTES: QuoteCheck = { total: 0, exact: 0, altered: 0, unknown: 0 };

export interface Quote {
  /** 例如“民法典第五百八十五条”。 */
  label: string;
  quote: string;
}

/** 重新查找每一条标明的条文，这样结果不依赖参赛者自己提供的来源。 */
export async function checkQuotes(quotes: readonly Quote[], retriever: Retriever, asOf: string): Promise<QuoteCheck> {
  const check = { ...NO_QUOTES, total: quotes.length };
  for (const { label, quote } of quotes) check[(await verifyQuote(retriever, { citation: label, quote, asOf })).verdict]++;
  return check;
}

/** `createFor` 接收作答所依据的日期，因为每个 Agent 的“今天”在创建时就确定了。 */
export function agentContestant(createFor: (asOf: string) => Agent, retriever: Retriever): Contestant {
  return async (testCase) => {
    const trace = new RunTrace();
    const turns = [{ role: "user" as const, content: formatQuestion(testCase) }];
    try {
      return await answerFrom(createFor(testCase.asOf).run(turns, { trace }), testCase, trace, retriever);
    } catch (error) {
      // 失败的运行会保留已完成的步骤，这样超时也能分析原因。
      if (error instanceof Error) Object.assign(error, { spans: trace.spans });
      throw error;
    }
  };
}

/** 从事件流中取出最终回答，并转换为评测结果。 */
async function answerFrom(
  events: AsyncIterable<AgentEvent>,
  testCase: ExamCase,
  trace: RunTrace,
  retriever: Retriever,
): ReturnType<Contestant> {
  for await (const event of events) {
    if (event.type !== "answer") continue;
    const { answer, usage, evidenceIds } = event;
    const missing = missingArticles(testCase.expected, evidenceIds);
    const costUsd = usage.estimatedCostUsd;
    const spans = trace.spans;
    if (answer.kind !== "research") {
      const text = answer.kind === "notice" ? answer.text : answer.questions.join("\n");
      return { quotes: NO_QUOTES, missing, costUsd, text, spans };
    }
    const quotes = answer.points.flatMap((p) => p.citations);
    return {
      choice: parseChoice(answer.conclusion),
      quotes: await checkQuotes(quotes, retriever, testCase.asOf),
      missing,
      costUsd,
      spans,
      text: [...answer.points.map((p) => `- ${p.text}（${p.citations.map((c) => `${c.label}：“${c.quote}”`).join("；")}）`), answer.conclusion].join("\n"),
    };
  }
  throw new Error("The agent finished without an answer");
}

// 闭卷作答的输出结构，尽量与 Agent 的草稿结构一致。
const ClosedBookSchema = z.object({
  points: z
    .array(
      z.object({
        text: z.string(),
        citations: z.array(z.object({ law: z.string(), article: z.number().int(), quote: z.string() })).max(5),
      }),
    )
    .max(8),
  conclusion: z.string().min(1),
});

/** 同一个模型、同样的思考量，但凭记忆作答，不提供检索到的法条。 */
export function closedBookContestant(llm: LLMProvider, retriever: Retriever): Contestant {
  return async (testCase) => {
    const system = `你是中国民事法律专家。今天是 ${testCase.asOf}，按当时有效的法律回答问题。
输出字段：
- points：分析要点。citations 写明依据：law 是法律简称，如“民法典”；article 是条文编号，如 585；quote 是该条原文中的一句，逐字写出，不要概括。
- conclusion：直接回答问题，必须与要点一致。`;
    const { data, usage } = await structuredOutput(
      llm,
      {
        messages: [
          { role: "system", content: system },
          { role: "user", content: formatQuestion(testCase) },
        ],
        ...ANSWER_BUDGET,
      },
      ClosedBookSchema,
    );
    const quotes = data.points.flatMap((p) => p.citations.map((c) => ({ label: `${c.law}第${c.article}条`, quote: c.quote })));
    return {
      choice: parseChoice(data.conclusion),
      quotes: await checkQuotes(quotes, retriever, testCase.asOf),
      costUsd: usage.estimatedCostUsd,
      text: [...data.points.map((p) => `- ${p.text}（${p.citations.map((c) => `${c.law}第${c.article}条：“${c.quote}”`).join("；")}）`), data.conclusion].join("\n"),
    };
  };
}

/** 后面的每个请求也都会失败，分数反映的就会是账户问题，而不是参赛者的水平。 */
export const isAccountProblem = (error: unknown): boolean =>
  error instanceof LLMError && (error.code === "insufficient_balance" || error.code === "auth");

/** 每道题作答一次，同时进行几道。某道题失败会记录下来，不影响其他题；但如果是账户本身被拒绝，就会中止整个评测。 */
export async function runExam(
  contestant: Contestant,
  cases: readonly ExamCase[],
  { concurrency = 4, onResult }: { concurrency?: number; onResult?: (result: ExamResult) => void } = {},
): Promise<ExamResult[]> {
  const results = new Array<ExamResult>(cases.length);
  let next = 0;
  // 几个 worker 共用 next 计数器，谁空闲就领取下一题。JS 是单线程的，所以 next++ 不会冲突。
  const worker = async () => {
    for (let i = next++; i < cases.length; i = next++) {
      const testCase = cases[i]!;
      const startedAt = performance.now();
      const seconds = () => (performance.now() - startedAt) / 1000;
      try {
        const given = await contestant(testCase);
        results[i] = { id: testCase.id, seconds: seconds(), outcome: judge(testCase, given.choice, given.missing), ...given };
      } catch (error) {
        if (isAccountProblem(error)) {
          // 让其他 worker 也不再领取新题。
          next = cases.length;
          throw error;
        }
        const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        const spans = (error as { spans?: NodeSpan[] }).spans;
        results[i] = { id: testCase.id, seconds: seconds(), outcome: "error", quotes: NO_QUOTES, costUsd: null, text, ...(spans ? { spans } : {}) };
      }
      onResult?.(results[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, worker));
  return results;
}
