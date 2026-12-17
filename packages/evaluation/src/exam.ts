import { ANSWER_BUDGET, RunTrace, type Agent, type AgentEvent } from "@pla/core/agent";
import { LLMError, structuredOutput, type LLMProvider } from "@pla/core/llm";
import { verifyQuote, type Retriever } from "@pla/core/retrieval";
import type { NodeSpan } from "@pla/shared";
import { readFile } from "node:fs/promises";
import { z } from "zod";

const Letter = z.enum(["A", "B", "C", "D"]);
const ARTICLE_ID = /^[a-z0-9-]+:\d+$/;

/** A multiple-choice question. One or several options may be correct. */
export const ExamCaseSchema = z.object({
  id: z.string().min(1),
  /** Tune on "dev" only; "test" is for reporting. */
  split: z.enum(["dev", "test"]),
  topic: z.string().min(1),
  /** The day whose law decides the question. */
  asOf: z.iso.date(),
  question: z.string().min(1),
  options: z.object({ A: z.string().min(1), B: z.string().min(1), C: z.string().min(1), D: z.string().min(1) }),
  answer: z.array(Letter).min(1),
  /**
   * The question type printed on the exam paper. Real candidates are told it, so both contestants are too.
   * Leave it out when it is not known, for example for questions recalled by candidates.
   */
  kind: z.enum(["single", "multiple", "indefinite"]).optional(),
  /**
   * Articles the correct answer rests on. "a|b" accepts either: the agent picks the law in force when the
   * events happened, so a question set in 2005 may be answered from the Contract Law instead of the Civil Code.
   */
  expected: z
    .array(z.string().refine((entry) => entry.split("|").every((id) => ARTICLE_ID.test(id)), "Expected \"law-version:number\", alternatives separated by |"))
    .min(1),
});
export type ExamCase = z.infer<typeof ExamCaseSchema>;

export async function readExamCases(file: string): Promise<ExamCase[]> {
  const lines = (await readFile(file, "utf8")).split("\n").filter((l) => l.trim());
  const cases = lines.map((line) => ExamCaseSchema.parse(JSON.parse(line)));
  if (new Set(cases.map((c) => c.id)).size !== cases.length) throw new Error("Question ids must be unique");
  return cases;
}

/** Both contestants get exactly this text. It never contains the answer. */
export function formatQuestion({ question, options, kind }: ExamCase): string {
  const lines = Object.entries(options).map(([letter, text]) => `${letter}: ${text}`);
  return `${question}\n${lines.join("\n")}\n\n请逐项判断各选项，并在结论的最后写明答案，格式为“应选：”加选项字母。${KIND_NOTE[kind ?? "unknown"]}`;
}

/** Worded as on the exam paper. */
const KIND_NOTE = {
  single: "本题为单项选择题，只有一个正确答案。",
  multiple: "本题为多项选择题，至少有两个正确答案。",
  indefinite: "本题为不定项选择题，至少有一个正确答案。",
  unknown: "可能只有一项符合题目要求，也可能有多项。",
} as const;

/** Reads the letters after the last "应选："; undefined if the text does not commit to an answer. */
export function parseChoice(text: string): string | undefined {
  const last = [...text.matchAll(/应选[：:\s]*([A-D](?:[、,，和\s]*[A-D])*)/g)].at(-1)?.[1];
  return last ? normalize(last.match(/[A-D]/g)!) : undefined;
}

const normalize = (letters: readonly string[]) => [...new Set(letters)].sort().join("");

/**
 * - "no_answer": no letter was given, for example because the agent asked back or withheld its analysis
 * - "missing_evidence": an article the answer rests on was not retrieved, so the search is at fault
 * - "wrong_analysis": everything needed was there and the conclusion is still wrong
 */
export type Outcome = "correct" | "no_answer" | "missing_evidence" | "wrong_analysis" | "error";

export interface QuoteCheck {
  total: number;
  /** Copied word for word from the article they name. */
  exact: number;
  /** The named article is stored but does not contain these words. */
  altered: number;
  /** Names a law or article that is not stored, so it cannot be judged. */
  unknown: number;
}

export interface ExamResult {
  id: string;
  outcome: Outcome;
  choice?: string;
  quotes: QuoteCheck;
  /** Expected articles among the retrieved ones; only known for the agent. */
  missing?: string[];
  seconds: number;
  costUsd: number | null;
  /** The complete answer, for reading it afterwards. */
  text: string;
  /** Time, tokens and cost per agent step; only known for the agent. */
  spans?: NodeSpan[];
}

export type Contestant = (testCase: ExamCase) => Promise<Omit<ExamResult, "id" | "seconds" | "outcome">>;

/** Expected entries none of whose alternatives was retrieved. */
export function missingArticles(expected: readonly string[], retrieved: readonly string[]): string[] {
  return expected.filter((entry) => !entry.split("|").some((id) => retrieved.includes(id)));
}

export function judge(testCase: ExamCase, choice: string | undefined, missing: readonly string[] = []): Outcome {
  if (!choice) return "no_answer";
  if (choice === normalize(testCase.answer)) return "correct";
  return missing.length > 0 ? "missing_evidence" : "wrong_analysis";
}

const NO_QUOTES: QuoteCheck = { total: 0, exact: 0, altered: 0, unknown: 0 };

export interface Quote {
  /** For example "民法典第五百八十五条". */
  label: string;
  quote: string;
}

/** Looks up every named article again, so that the result does not rely on the contestant's own sources. */
export async function checkQuotes(quotes: readonly Quote[], retriever: Retriever, asOf: string): Promise<QuoteCheck> {
  const check = { ...NO_QUOTES, total: quotes.length };
  for (const { label, quote } of quotes) check[(await verifyQuote(retriever, { citation: label, quote, asOf })).verdict]++;
  return check;
}

/** `createFor` receives the day to answer as of, because an agent is bound to its "today". */
export function agentContestant(createFor: (asOf: string) => Agent, retriever: Retriever): Contestant {
  return async (testCase) => {
    const trace = new RunTrace();
    const turns = [{ role: "user" as const, content: formatQuestion(testCase) }];
    try {
      return await answerFrom(createFor(testCase.asOf).run(turns, { trace }), testCase, trace, retriever);
    } catch (error) {
      // A failed run keeps the steps it got through, so that a timeout can still be explained.
      if (error instanceof Error) Object.assign(error, { spans: trace.spans });
      throw error;
    }
  };
}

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

/** The same model with the same amount of thinking, but from memory instead of retrieved statutes. */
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

/** Every further request would fail too, and the score would measure the account instead of the contestant. */
export const isAccountProblem = (error: unknown): boolean =>
  error instanceof LLMError && (error.code === "insufficient_balance" || error.code === "auth");

/**
 * Answers every question once, a few at a time. A failed question is recorded and does not stop the rest,
 * unless the account itself is refused: then the whole run throws.
 */
export async function runExam(
  contestant: Contestant,
  cases: readonly ExamCase[],
  { concurrency = 4, onResult }: { concurrency?: number; onResult?: (result: ExamResult) => void } = {},
): Promise<ExamResult[]> {
  const results = new Array<ExamResult>(cases.length);
  let next = 0;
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
