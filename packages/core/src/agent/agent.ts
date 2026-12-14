import { Annotation, END, START, StateGraph, type LangGraphRunnableConfig } from "@langchain/langgraph";
import type { Answer, ChatTurn, ResearchAnswer, Step } from "@pla/shared";
import { formatArticleLabel, formatQuoteLabel } from "../law/index";
import { addUsage, structuredOutput, type LLMProvider, type Usage } from "../llm/index";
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
import { findUnsupportedMentions, pruneDraft, verifyDraft, type Issue } from "./verify";

/** New articles per search round and per searched date, so that each of two laws gets its full share. */
const EVIDENCE_PER_SEARCH = 12;
const MAX_SEARCH_ROUNDS = 2;
/** Includes reasoning tokens, so leave room for both. */
const MAX_ANSWER_TOKENS = 8_000;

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
  run(turns: ChatTurn[], signal?: AbortSignal): AsyncGenerator<AgentEvent>;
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

export function createAgent(options: AgentOptions): Agent {
  const { llm, retriever } = options;
  const emit = (config: LangGraphRunnableConfig, step: Step) => config.writer?.(step);

  async function understand(state: AgentState, config: LangGraphRunnableConfig): Promise<Update> {
    emit(config, { name: "understand" });
    const { turns } = state;
    const today = options.today();
    const { data, usage } = await planResearch(llm, turns, today, config.signal);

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
  }

  async function search(state: AgentState, config: LangGraphRunnableConfig): Promise<Update> {
    const { pendingQueries, asOf } = state;
    // The first query of the first round is the question itself, which the user already sees. Models also
    // search for articles they remember; those are fine as search words but must not be shown as facts.
    const shown = (state.searchRounds === 0 ? pendingQueries.slice(1) : pendingQueries).filter(
      (q) => findUnsupportedMentions(q, [], userTextOf(state.turns)).length === 0,
    );
    emit(config, { name: "search", queries: shown, asOf });
    const { evidence, degraded } = await searchAll(retriever, pendingQueries, asOf, config.signal);
    return {
      evidence: mergeEvidence(state.evidence, evidence, EVIDENCE_PER_SEARCH * asOf.length),
      pendingQueries: [],
      searchRounds: 1,
      notes: degraded ? ["语义检索暂时不可用，本次只使用了关键词检索，可能遗漏相关条文。"] : [],
      ...(evidence.length === 0 && state.evidence.length === 0 ? { answer: noEvidence(asOf, state.notes) } : {}),
    };
  }

  async function analyze(state: AgentState, config: LangGraphRunnableConfig): Promise<Update> {
    const { plan, draft, issues, evidence, turns, asOf } = state;
    const rejected = draft && issues.length > 0 ? { draft, issues } : undefined;
    emit(config, rejected ? { name: "revise", problems: issues.length } : { name: "analyze", articles: evidence.length });

    const maySearch = !rejected && state.searchRounds < MAX_SEARCH_ROUNDS;
    const { data, usage } = await structuredOutput(
      llm,
      {
        messages: answerPrompt({ question: plan!.question, turns, evidence, asOf, maySearch, rejected }),
        thinking: "low",
        maxTokens: MAX_ANSWER_TOKENS,
        signal: config.signal,
      },
      maySearch ? DraftSchema : FinalDraftSchema,
    );
    if (data.action === "search") return { usage, pendingQueries: data.queries };
    return { usage, draft: data, issues: [], revisions: rejected ? 1 : 0 };
  }

  async function verify(state: AgentState, config: LangGraphRunnableConfig): Promise<Update> {
    emit(config, { name: "verify" });
    const { evidence, notes, asOf } = state;
    const draft = state.draft!;
    const issues = verifyDraft(draft, evidence, userTextOf(state.turns));
    if (issues.length > 0 && state.revisions < options.maxRevisions) return { issues };

    const kept = pruneDraft(draft, issues);
    if (!kept) return { issues, answer: unverifiable(asOf, notes) };
    const removed = issues.length > 0 ? ["部分内容没有通过引用核验，已经删除，分析可能不完整。"] : [];
    return { issues, answer: buildAnswer(kept, evidence, asOf, [...notes, ...removed]) };
  }

  const graph = new StateGraph(State)
    .addNode("understand", understand)
    .addNode("search", search)
    .addNode("analyze", analyze)
    .addNode("verify", verify)
    .addEdge(START, "understand")
    .addConditionalEdges("understand", (s) => (s.answer ? END : "search"), [END, "search"])
    .addConditionalEdges("search", (s) => (s.answer ? END : "analyze"), [END, "analyze"])
    .addConditionalEdges("analyze", (s) => (s.pendingQueries.length > 0 ? "search" : "verify"), ["search", "verify"])
    .addConditionalEdges("verify", (s) => (s.answer ? END : "analyze"), [END, "analyze"])
    .compile();

  return {
    async *run(turns, signal) {
      const timeout = AbortSignal.timeout(options.maxRunMs);
      let state: AgentState | undefined;
      try {
        const stream = await graph.stream(
          { turns },
          {
            streamMode: ["custom", "values"],
            recursionLimit: options.maxSteps,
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
      yield { type: "answer", answer: state.answer, usage: state.usage, evidenceIds: state.evidence.map((e) => e.id) };
    },
  };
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
