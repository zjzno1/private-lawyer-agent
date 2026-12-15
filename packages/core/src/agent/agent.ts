import { createHash } from "node:crypto";
import { Annotation, END, START, StateGraph, type BaseCheckpointSaver, type LangGraphRunnableConfig } from "@langchain/langgraph";
import type { Answer, ChatTurn, NodeName, ResearchAnswer, SpanDetail, Step } from "@pla/shared";
import { z } from "zod";
import { formatArticleLabel, formatQuoteLabel } from "../law/index";
import { addUsage, structuredOutput, type ChatRequest, type LLMProvider, type Usage } from "../llm/index";
import { reciprocalRankFusion, type Evidence, type Retriever } from "../retrieval/index";
import { chooseSearchDates } from "./dates";
import { answerPrompt, understandPrompt, type LabelledEvidence } from "./prompts";
import {
  DraftSchema,
  FinalDraftSchema,
  UnderstandingSchema,
  UnderstandingWithoutClarifySchema,
  type Draft,
  type ResearchPlan,
  type Understanding,
} from "./schemas";
import type { RunTrace } from "./trace";
import { findUnsupportedMentions, pruneDraft, verifyDraft, type Issue } from "./verify";

/** New articles per search round and per searched date, so that each of two laws gets its full share. */
const EVIDENCE_PER_SEARCH = 12;
const MAX_SEARCH_ROUNDS = 2;
/**
 * How the answer is written. Exported so that a comparison without retrieval can think just as much.
 * Part of the version: a different setting is a different agent.
 */
export const ANSWER_BUDGET = {
  thinking: "low",
  /** Includes reasoning tokens, so leave room for both. Hard questions have needed more than 7_500. */
  maxTokens: 12_000,
  /** At the slowest rate seen, about 115 tokens a second, a full-length answer takes about 105 seconds. */
  timeoutMs: 120_000,
} as const satisfies Pick<ChatRequest, "thinking" | "maxTokens" | "timeoutMs">;

export interface AgentOptions {
  llm: LLMProvider;
  retriever: Retriever;
  /** How often a draft that fails verification may be rewritten. */
  maxRevisions: number;
  /** Upper bound on graph steps, as a safety net against endless loops. */
  maxSteps: number;
  maxRunMs: number;
  /** Current date in China as "YYYY-MM-DD". */
  today: () => string;
  /**
   * Keeps the state after every step, so that a run that failed half-way can go on from the last finished
   * step instead of paying for it again. Without it, every run starts from the beginning.
   */
  checkpointer?: BaseCheckpointSaver;
}

export interface RunOptions {
  signal?: AbortSignal;
  /** Records where the time and money went; it keeps the spans of a failed run too. */
  trace?: RunTrace;
  /**
   * Identifies one question, the same on every attempt to answer it, without "@". With a checkpointer, an
   * unfinished run of the same agent version under this id is resumed; its saved state is deleted once an
   * answer is out. State is saved under "<threadId>@<version>".
   */
  threadId?: string;
}

export type AgentEvent =
  | { type: "step"; step: Step }
  /** `evidenceIds` lists everything the model was given, cited or not, to tell search from reasoning errors. */
  | { type: "answer"; answer: Answer; usage: Usage; evidenceIds: string[] };

/** First step of a run: decides whether to search, ask back or reply, and turns the question into searches. */
export function planResearch(llm: LLMProvider, turns: ChatTurn[], today: string, signal?: AbortSignal) {
  const previous = turns.at(-2);
  const mayClarify = !(previous?.role === "assistant" && previous.kind === "clarification");
  return structuredOutput<Understanding>(
    llm,
    { messages: understandPrompt(turns, today, mayClarify), tier: "fast", maxTokens: 2_000, signal },
    mayClarify ? UnderstandingSchema : UnderstandingWithoutClarifySchema,
  );
}

export interface Agent {
  /** Yields progress and then exactly one answer. Throws on failure, cancellation or timeout. */
  run(turns: ChatTurn[], options?: RunOptions): AsyncGenerator<AgentEvent>;
  /** Changes whenever the prompts, output schemas or limits change, so that runs can be compared by version. */
  readonly version: string;
}

export class AgentTimeoutError extends Error {
  override name = "AgentTimeoutError";
}

const State = Annotation.Root({
  turns: Annotation<ChatTurn[]>,
  plan: Annotation<ResearchPlan | undefined>,
  asOf: Annotation<string[]>,
  /** Notes added by the program rather than by the model. */
  notes: Annotation<string[]>({ reducer: (a, b) => [...new Set([...a, ...b])], default: () => [] }),
  pendingQueries: Annotation<string[]>,
  searchRounds: Annotation<number>({ reducer: (a, b) => a + b, default: () => 0 }),
  evidence: Annotation<LabelledEvidence[]>({ reducer: (_, b) => b, default: () => [] }),
  draft: Annotation<Draft | undefined>,
  issues: Annotation<Issue[]>({ reducer: (_, b) => b, default: () => [] }),
  revisions: Annotation<number>({ reducer: (a, b) => a + b, default: () => 0 }),
  usage: Annotation<Usage | undefined>({ reducer: (a, b) => (a && b ? addUsage(a, b) : (b ?? a)), default: () => undefined }),
  answer: Annotation<Answer | undefined>,
});
type AgentState = typeof State.State;
type Update = Partial<typeof State.Update>;

const userTextOf = (turns: ChatTurn[]) =>
  turns.flatMap((t) => (t.role === "user" ? [t.content] : [])).join("\n");

/** Later rounds keep the earlier articles, so that "E3" means the same article in every prompt. */
function mergeEvidence(known: LabelledEvidence[], found: Evidence[], limit: number): LabelledEvidence[] {
  const ids = new Set(known.map((e) => e.id));
  const added = found.filter((e) => !ids.has(e.id)).slice(0, limit);
  return [...known, ...added.map((e, i) => ({ ...e, ref: `E${known.length + i + 1}` }))];
}

/** Searches with several queries and dates at once and merges the result lists by rank. */
export async function searchAll(
  retriever: Retriever,
  queries: string[],
  asOf: string[],
  signal?: AbortSignal,
): Promise<{ evidence: Evidence[]; degraded: boolean }> {
  const perDate = await Promise.all(
    asOf.map(async (date) => {
      const results = await Promise.all(queries.map((query) => retriever.search({ query, asOf: date, limit: 20, signal })));
      const byId = new Map(results.flatMap((r) => r.evidence).map((e) => [e.id, e]));
      const cited = results.flatMap((r) => r.evidence.filter((e) => e.match.cited).map((e) => e.id));
      const fused = reciprocalRankFusion(results.map((r) => r.evidence.map((e) => e.id))).map((r) => r.id);
      const evidence = [...new Set([...cited, ...fused])].flatMap((id) => byId.get(id) ?? []);
      return { evidence, degraded: results.some((r) => r.degraded) };
    }),
  );
  // Take turns between the dates, so that both laws are represented when the list is cut off.
  const longest = Math.max(...perDate.map((r) => r.evidence.length));
  const merged = new Map<string, Evidence>();
  for (let i = 0; i < longest; i++) {
    for (const { evidence } of perDate) {
      const item = evidence[i];
      if (item && !merged.has(item.id)) merged.set(item.id, item);
    }
  }
  return { evidence: [...merged.values()], degraded: perDate.some((r) => r.degraded) };
}

/** Key of the run's trace in the graph config. */
const TRACE = "trace";

interface NodeContext {
  /** The model, with calls recorded in this node's span when the run is traced. */
  llm: LLMProvider;
  /** Counts and labels for the trace; never text derived from the conversation. */
  note: (detail: SpanDetail) => void;
}

type NodeFn = (state: AgentState, config: LangGraphRunnableConfig, ctx: NodeContext) => Promise<Update>;

export function createAgent(options: AgentOptions): Agent {
  const { llm, retriever } = options;
  const emit = (config: LangGraphRunnableConfig, step: Step) => config.writer?.(step);

  /** Times the node and records its model calls when the run has a trace. */
  const traced =
    (name: NodeName, fn: NodeFn) =>
    async (state: AgentState, config: LangGraphRunnableConfig): Promise<Update> => {
      const trace = config.configurable?.[TRACE] as RunTrace | undefined;
      if (!trace) return fn(state, config, { llm, note: () => {} });
      const span = trace.begin(name);
      try {
        const update = await fn(state, config, { llm: span.llm(llm), note: span.note });
        span.end();
        return update;
      } catch (err) {
        span.end(err);
        throw err;
      }
    };

  const understand: NodeFn = async (state, config, { llm, note }) => {
    emit(config, { name: "understand" });
    const { turns } = state;
    const today = options.today();
    const { data, usage } = await planResearch(llm, turns, today, config.signal);
    note({ route: data.route });

    // These texts skip retrieval and verification, so they must not contain anything that would need a
    // source, nor links or contact details. A failed text is replaced, not revised: it is short anyway.
    const userText = userTextOf(turns);
    const clean = (text: string) => findUnsupportedMentions(text, [], userText).length === 0;
    if (data.route === "clarify") {
      const questions = data.questions.every(clean) ? data.questions : [GENERIC_QUESTION];
      return { usage, answer: { kind: "clarification", questions } };
    }
    if (data.route === "reply") return { usage, answer: { kind: "notice", text: clean(data.text) ? data.text : OUT_OF_SCOPE } };
    const { asOf, caveat } = chooseSearchDates(data.contractDate, data.eventDate, today);
    // The user's own words stay in the search: a rewrite may drop details or an article they named.
    const original = turns.at(-1)!.content.slice(0, 500);
    return { usage, plan: data, asOf, notes: caveat ? [caveat] : [], pendingQueries: [...new Set([original, ...data.queries])] };
  };

  const search: NodeFn = async (state, config, { note }) => {
    const { pendingQueries, asOf } = state;
    // The first query of the first round is the question itself, which the user already sees. Models also
    // search for articles they remember; those are fine as search words but must not be shown as facts.
    const shown = (state.searchRounds === 0 ? pendingQueries.slice(1) : pendingQueries).filter(
      (q) => findUnsupportedMentions(q, [], userTextOf(state.turns)).length === 0,
    );
    emit(config, { name: "search", queries: shown, asOf });
    const { evidence, degraded } = await searchAll(retriever, pendingQueries, asOf, config.signal);
    const merged = mergeEvidence(state.evidence, evidence, EVIDENCE_PER_SEARCH * asOf.length);
    note({ queries: pendingQueries.length, dates: asOf.length, found: evidence.length, added: merged.length - state.evidence.length, degraded });
    return {
      evidence: merged,
      pendingQueries: [],
      searchRounds: 1,
      notes: degraded ? ["语义检索暂时不可用，本次只使用了关键词检索，可能遗漏相关条文。"] : [],
      ...(evidence.length === 0 && state.evidence.length === 0 ? { answer: noEvidence(asOf, state.notes) } : {}),
    };
  };

  const analyze: NodeFn = async (state, config, { llm, note }) => {
    const { plan, draft, issues, evidence, turns, asOf } = state;
    const rejected = draft && issues.length > 0 ? { draft, issues } : undefined;
    emit(config, rejected ? { name: "revise", problems: issues.length } : { name: "analyze", articles: evidence.length });

    const maySearch = !rejected && state.searchRounds < MAX_SEARCH_ROUNDS;
    const { data, usage } = await structuredOutput(
      llm,
      {
        messages: answerPrompt({ question: plan!.question, turns, evidence, asOf, maySearch, rejected }),
        ...ANSWER_BUDGET,
        signal: config.signal,
      },
      maySearch ? DraftSchema : FinalDraftSchema,
    );
    note({ articles: evidence.length, revision: Boolean(rejected), action: data.action });
    if (data.action === "search") return { usage, pendingQueries: data.queries };
    return { usage, draft: data, issues: [], revisions: rejected ? 1 : 0 };
  };

  const verify: NodeFn = async (state, config, { note }) => {
    emit(config, { name: "verify" });
    const { evidence, notes, asOf } = state;
    const draft = state.draft!;
    const issues = verifyDraft(draft, evidence, userTextOf(state.turns));
    note({ issues: issues.length });
    if (issues.length > 0 && state.revisions < options.maxRevisions) return { issues };

    const kept = pruneDraft(draft, issues);
    if (!kept) return { issues, answer: unverifiable(asOf, notes) };
    const removed = issues.length > 0 ? ["部分内容没有通过引用核验，已经删除，分析可能不完整。"] : [];
    return { issues, answer: buildAnswer(kept, evidence, asOf, [...notes, ...removed]) };
  };

  const graph = new StateGraph(State)
    .addNode("understand", traced("understand", understand))
    .addNode("search", traced("search", search))
    .addNode("analyze", traced("analyze", analyze))
    .addNode("verify", traced("verify", verify))
    .addEdge(START, "understand")
    .addConditionalEdges("understand", (s) => (s.answer ? END : "search"), [END, "search"])
    .addConditionalEdges("search", (s) => (s.answer ? END : "analyze"), [END, "analyze"])
    .addConditionalEdges("analyze", (s) => (s.pendingQueries.length > 0 ? "search" : "verify"), ["search", "verify"])
    .addConditionalEdges("verify", (s) => (s.answer ? END : "analyze"), [END, "analyze"])
    .compile({ checkpointer: options.checkpointer });

  const version = agentVersion(options);
  const { checkpointer } = options;

  /** True if an unfinished run on the same conversation is saved under the id. */
  const resumable = async (thread: string, turns: ChatTurn[]): Promise<boolean> => {
    const saved = await graph.getState({ configurable: { thread_id: thread } });
    return saved.next.length > 0 && JSON.stringify((saved.values as Partial<AgentState>).turns) === JSON.stringify(turns);
  };

  return {
    version,
    async *run(turns, { signal, trace, threadId } = {}) {
      const timeout = AbortSignal.timeout(options.maxRunMs);
      // The version is part of the id: another version may have other steps or another state, so it starts over.
      const thread = checkpointer && threadId ? `${threadId}@${version}` : undefined;
      let state: AgentState | undefined;
      try {
        const resume = thread ? await resumable(thread, turns) : false;
        if (thread && !resume) await checkpointer!.deleteThread(thread);
        const stream = await graph.stream(
          // No input means: go on from the saved state.
          resume ? null : { turns },
          {
            streamMode: ["custom", "values"],
            recursionLimit: options.maxSteps,
            configurable: { ...(trace ? { [TRACE]: trace } : {}), ...(thread ? { thread_id: thread } : {}) },
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          },
        );
        for await (const [mode, chunk] of stream) {
          if (mode === "custom") yield { type: "step", step: chunk as Step };
          else state = chunk as AgentState;
        }
      } catch (cause) {
        if (timeout.aborted && !signal?.aborted) {
          throw new AgentTimeoutError(`No answer within ${options.maxRunMs} ms`, { cause });
        }
        throw cause;
      }
      if (!state?.answer || !state.usage) throw new Error("Agent finished without an answer");
      // The saved steps hold the user's words and are no longer needed. If this fails, a later sweep removes them.
      if (thread) await checkpointer!.deleteThread(thread).catch(() => {});
      yield { type: "answer", answer: state.answer, usage: state.usage, evidenceIds: state.evidence.map((e) => e.id) };
    },
  };
}

/**
 * A short hash of everything that shapes the model's work: the prompt templates (rendered with fixed
 * sample input), the output schemas and the limits. Models are recorded per call instead, and the rule
 * checks in verify.ts are not covered.
 */
function agentVersion(options: AgentOptions): string {
  const turns: ChatTurn[] = [{ role: "user", content: "x" }];
  const prompts = [
    understandPrompt(turns, "2000-01-01", true),
    understandPrompt(turns, "2000-01-01", false),
    answerPrompt({ question: "x", turns, evidence: [], asOf: ["2000-01-01"], maySearch: true }),
  ];
  const schemas = [UnderstandingSchema, UnderstandingWithoutClarifySchema, DraftSchema, FinalDraftSchema].map((s) =>
    z.toJSONSchema(s, { io: "input" }),
  );
  const limits = [EVIDENCE_PER_SEARCH, MAX_SEARCH_ROUNDS, ANSWER_BUDGET.maxTokens, ANSWER_BUDGET.timeoutMs, ANSWER_BUDGET.thinking, options.maxRevisions, options.maxSteps];
  return createHash("sha256").update(JSON.stringify({ prompts, schemas, limits })).digest("hex").slice(0, 12);
}

const OUT_OF_SCOPE = "本系统只处理合同等民事法律问题，无法回答这个问题。";
const GENERIC_QUESTION = "请具体说明发生了什么事、什么时候发生的，以及你希望得到什么结果。";

function research(asOf: string[], conclusion: string, caveats: string[]): ResearchAnswer {
  return { kind: "research", asOf, conclusion, points: [], suggestions: [], caveats, sources: [] };
}

const noEvidence = (asOf: string[], notes: string[]) =>
  research(asOf, `本系统收录的法律中，没有找到在 ${asOf.join("、")} 有效的相关条文，无法给出有依据的结论。`, notes);

const unverifiable = (asOf: string[], notes: string[]) =>
  research(asOf, "生成的分析没有通过引用核验，因此不展示。可以换一种说法或补充事实后重试。", notes);

function buildAnswer(draft: Draft, evidence: LabelledEvidence[], asOf: string[], notes: string[]): ResearchAnswer {
  const byRef = new Map(evidence.map((e) => [e.ref, e]));
  const cited = new Map<string, LabelledEvidence>();
  const points = draft.points.map(({ text, citations }) => ({
    text,
    citations: citations.map(({ ref, quote }) => {
      const article = byRef.get(ref)!;
      cited.set(article.id, article);
      const trimmed = quote.trim();
      return {
        sourceId: article.id,
        label: `${article.lawShortTitle}${formatQuoteLabel(article.number, article.text, trimmed)}`,
        quote: trimmed,
      };
    }),
  }));
  return {
    kind: "research",
    asOf,
    conclusion: draft.conclusion,
    points,
    suggestions: draft.suggestions,
    caveats: [...notes, ...draft.caveats],
    sources: [...cited.values()].map((e) => ({
      id: e.id,
      label: `${e.lawShortTitle}${formatArticleLabel(e.number)}`,
      lawTitle: e.lawTitle,
      documentNumber: e.documentNumber,
      path: e.path,
      text: e.text,
      effectiveFrom: e.effectiveFrom,
      effectiveTo: e.effectiveTo,
      sourceUrl: e.sourceUrl,
    })),
  };
}
