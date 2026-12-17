// 法律问答 Agent 的主流程，用 LangGraph 的状态图实现：
// understand（理解问题、制定检索计划）→ search（检索条文）→ analyze（写回答草稿）→ verify（逐字核对引文）。
// 有两处循环：analyze 发现缺条文时回到 search；verify 没通过时回到 analyze 修改。
import { createHash } from "node:crypto";
import { Annotation, END, START, StateGraph, type BaseCheckpointSaver, type LangGraphRunnableConfig } from "@langchain/langgraph";
import type { Answer, ChatTurn, NodeName, ResearchAnswer, SpanDetail, Step } from "@pla/shared";
import { z } from "zod";
import { formatQuoteLabel } from "../law/index";
import { addUsage, structuredOutput, type ChatRequest, type LLMProvider, type Usage } from "../llm/index";
import { reciprocalRankFusion, toSource, type Evidence, type Retriever } from "../retrieval/index";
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

/** 每轮检索、每个日期最多新增多少条条文。按日期计算名额，这样需要同时查新旧两部法律时，每部都能拿到完整份额。 */
const EVIDENCE_PER_SEARCH = 12;
// 最多检索几轮。第一轮由检索计划发起，之后由 analyze 在发现缺少条文时发起。
const MAX_SEARCH_ROUNDS = 2;
/**
 * 写回答时的模型参数。导出是为了让“不检索、直接回答”的对照实验也能用同样的思考量。它参与版本号计算：参数不同，
 * 就视为不同的 Agent。
 */
export const ANSWER_BUDGET = {
  thinking: "high",
  /** 包含推理 token，所以要给推理和正文都留出空间。难题即使在 "low" 档也出现过超过 7_500 的情况。 */
  maxTokens: 20_000,
  /** 按观察到的最慢速度（约每秒 115 个 token），写满长度的回答大约需要 175 秒。 */
  timeoutMs: 180_000,
} as const satisfies Pick<ChatRequest, "thinking" | "maxTokens" | "timeoutMs">;

/** 创建 Agent 所需的依赖和限制。模型和检索器都从外部传入，测试时可以换成假的实现。 */
export interface AgentOptions {
  llm: LLMProvider;
  retriever: Retriever;
  /** 草稿没通过核验时，最多允许重写几次。 */
  maxRevisions: number;
  /** 状态图的总步数上限，防止无限循环的最后一道保险。 */
  maxSteps: number;
  /** 一次运行的总时长上限（毫秒），超时抛出 AgentTimeoutError。 */
  maxRunMs: number;
  /** 中国的当前日期，格式 "YYYY-MM-DD"。 */
  today: () => string;
  /** 每一步结束后保存状态，中途失败的运行可以从最后完成的一步继续，不必重新花钱。不提供时，每次都从头开始。 */
  checkpointer?: BaseCheckpointSaver;
}

/** 单次运行的可选参数。 */
export interface RunOptions {
  signal?: AbortSignal;
  /** 记录时间和费用花在哪里；运行失败时，已记录的部分也会保留。 */
  trace?: RunTrace;
  /**
   * 标识一个问题，同一个问题每次重试都用同一个 id，不能包含 "@"。有 checkpointer 时，会恢复该 id 下同一 Agent
   * 版本未完成的运行；得到回答后，保存的状态随即删除。状态保存在 "<threadId>@<version>" 下。
   */
  threadId?: string;
}

/** 运行过程中产生的事件：若干个 step（进度），最后一个 answer（结果）。 */
export type AgentEvent =
  | { type: "step"; step: Step }
  /** `evidenceIds` 列出提供给模型的全部条文，不管有没有被引用，用来区分是检索没找到，还是模型推理出错。 */
  | { type: "answer"; answer: Answer; usage: Usage; evidenceIds: string[] };

/** 运行的第一步：决定是检索、追问还是直接回复，并把问题改写成检索语句。 */
export function planResearch(llm: LLMProvider, turns: ChatTurn[], today: string, signal?: AbortSignal) {
  // turns 的最后一条是用户的新问题，倒数第二条就是上一次的回答。如果上次已经追问过，这次就不允许再追问。
  const previous = turns.at(-2);
  const mayClarify = !(previous?.role === "assistant" && previous.kind === "clarification");
  return structuredOutput<Understanding>(
    llm,
    { messages: understandPrompt(turns, today, mayClarify), tier: "fast", maxTokens: 2_000, signal },
    mayClarify ? UnderstandingSchema : UnderstandingWithoutClarifySchema,
  );
}

export interface Agent {
  /** 先产生进度事件，最后产生且只产生一个回答。失败、取消或超时会抛出异常。 */
  run(turns: ChatTurn[], options?: RunOptions): AsyncGenerator<AgentEvent>;
  /** 提示词、输出结构或各种限制改变时，版本号随之改变，这样可以按版本比较运行效果。 */
  readonly version: string;
}

/** 整次运行超过 maxRunMs 时抛出，与用户主动取消区分开。 */
export class AgentTimeoutError extends Error {
  override name = "AgentTimeoutError";
}

/** 状态图的共享状态。每个节点只返回自己要改的字段，由 reducer 决定怎样与旧值合并；没写 reducer 的字段直接覆盖。 */
const State = Annotation.Root({
  turns: Annotation<ChatTurn[]>,
  plan: Annotation<ResearchPlan | undefined>,
  asOf: Annotation<string[]>,
  /** 由程序（而不是模型）添加的说明。合并时去重。 */
  notes: Annotation<string[]>({ reducer: (a, b) => [...new Set([...a, ...b])], default: () => [] }),
  pendingQueries: Annotation<string[]>,
  // 节点返回增量（本轮加 1），reducer 负责累加。
  searchRounds: Annotation<number>({ reducer: (a, b) => a + b, default: () => 0 }),
  // 节点返回的已经是合并后的完整列表，所以直接用新值替换。
  evidence: Annotation<LabelledEvidence[]>({ reducer: (_, b) => b, default: () => [] }),
  draft: Annotation<Draft | undefined>,
  issues: Annotation<Issue[]>({ reducer: (_, b) => b, default: () => [] }),
  // 已经重写过几次。
  revisions: Annotation<number>({ reducer: (a, b) => a + b, default: () => 0 }),
  // 累加各节点的 token 用量，得到整次运行的总量。
  usage: Annotation<Usage | undefined>({ reducer: (a, b) => (a && b ? addUsage(a, b) : (b ?? a)), default: () => undefined }),
  answer: Annotation<Answer | undefined>,
});
type AgentState = typeof State.State;
type Update = Partial<typeof State.Update>;

// 只取用户说过的话，用来判断某个条文编号是不是用户自己提到的。
const userTextOf = (turns: ChatTurn[]) =>
  turns.flatMap((t) => (t.role === "user" ? [t.content] : [])).join("\n");

/** 把新找到的条文追加到已有列表后面。前几轮的条文保持原位，这样 "E3" 在每次提示词中都指同一条。 */
function mergeEvidence(known: LabelledEvidence[], found: Evidence[], limit: number): LabelledEvidence[] {
  const ids = new Set(known.map((e) => e.id));
  const added = found.filter((e) => !ids.has(e.id)).slice(0, limit);
  return [...known, ...added.map((e, i) => ({ ...e, ref: `E${known.length + i + 1}` }))];
}

/** 用多条检索语句、多个日期同时检索，再按名次合并结果。 */
export async function searchAll(
  retriever: Retriever,
  queries: string[],
  asOf: string[],
  signal?: AbortSignal,
): Promise<{ evidence: Evidence[]; degraded: boolean }> {
  const perDate = await Promise.all(
    asOf.map(async (date) => {
      // 同一日期内并行执行所有检索语句。
      const results = await Promise.all(queries.map((query) => retriever.search({ query, asOf: date, limit: 20, signal })));
      const byId = new Map(results.flatMap((r) => r.evidence).map((e) => [e.id, e]));
      // 用户点名的条文（cited）排在最前，其余按 RRF 融合后的名次排列，再用 Set 去重。
      const cited = results.flatMap((r) => r.evidence.filter((e) => e.match.cited).map((e) => e.id));
      const fused = reciprocalRankFusion(results.map((r) => r.evidence.map((e) => e.id))).map((r) => r.id);
      const evidence = [...new Set([...cited, ...fused])].flatMap((id) => byId.get(id) ?? []);
      return { evidence, degraded: results.some((r) => r.degraded) };
    }),
  );
  // 各日期轮流取一条，这样列表被截断时，两部法律都有条文保留下来。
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

/** 在状态图配置中存放运行追踪对象的键名。 */
const TRACE = "trace";

/** 传给每个节点的上下文。 */
interface NodeContext {
  /** 模型客户端。运行开启追踪时，调用会记录到当前节点的 span 中。 */
  llm: LLMProvider;
  /** 写入追踪的计数和标签；绝不能包含来自对话的文字。 */
  note: (detail: SpanDetail) => void;
}

/** 节点函数：读取状态，返回要更新的字段。 */
type NodeFn = (state: AgentState, config: LangGraphRunnableConfig, ctx: NodeContext) => Promise<Update>;

/** 组装并返回一个 Agent。四个节点函数都是闭包，共用 options 中的模型和检索器。 */
export function createAgent(options: AgentOptions): Agent {
  const { llm, retriever } = options;
  // 通过 LangGraph 的自定义流，把进度推送给调用方。
  const emit = (config: LangGraphRunnableConfig, step: Step) => config.writer?.(step);

  /** 给节点包一层：运行带有追踪对象时，记录节点耗时和其中的模型调用。 */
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

  // 节点一：理解问题。产出三选一：追问、直接回复，或者检索计划。
  const understand: NodeFn = async (state, config, { llm, note }) => {
    emit(config, { name: "understand" });
    const { turns } = state;
    const today = options.today();
    const { data, usage } = await planResearch(llm, turns, today, config.signal);
    note({ route: data.route });

    // 这些文字不经过检索和核验，所以不能包含需要出处的内容，也不能有链接或联系方式。
    // 不合格的文字直接换成固定文案，不再让模型修改，反正它很短。
    const userText = userTextOf(turns);
    const clean = (text: string) => findUnsupportedMentions(text, [], userText).length === 0;
    if (data.route === "clarify") {
      const questions = data.questions.every(clean) ? data.questions : [GENERIC_QUESTION];
      return { usage, answer: { kind: "clarification", questions } };
    }
    if (data.route === "reply") return { usage, answer: { kind: "notice", text: clean(data.text) ? data.text : OUT_OF_SCOPE } };
    const { asOf, caveat } = chooseSearchDates(data.contractDate, data.eventDate, today);
    // 用户的原话也要参与检索：改写可能丢掉细节，或者丢掉用户点名的条文。
    const original = turns.at(-1)!.content.slice(0, 500);
    return { usage, plan: data, asOf, notes: caveat ? [caveat] : [], pendingQueries: [...new Set([original, ...data.queries])] };
  };

  // 节点二：检索条文，把结果合并进 evidence。
  const search: NodeFn = async (state, config, { note }) => {
    const { pendingQueries, asOf } = state;
    // 第一轮的第一条检索语句就是问题本身，用户已经看到了，不用再展示。模型有时也会拿记忆中的条文编号去检索；
    // 用作检索词没问题，但不能当作事实展示给用户。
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
      // 到目前为止一条都没找到，就直接结束并如实告知，不让模型凭空作答。
      ...(evidence.length === 0 && state.evidence.length === 0 ? { answer: noEvidence(asOf, state.notes) } : {}),
    };
  };

  // 节点三：根据条文写草稿，或者修改没通过核验的草稿。
  const analyze: NodeFn = async (state, config, { llm, note }) => {
    const { plan, draft, issues, evidence, turns, asOf } = state;
    // 有草稿并且有问题，说明是从 verify 退回来修改的。
    const rejected = draft && issues.length > 0 ? { draft, issues } : undefined;
    emit(config, rejected ? { name: "revise", problems: issues.length } : { name: "analyze", articles: evidence.length });

    // 修改时不再检索；检索轮数用完后也不再检索，此时换用只允许输出回答的结构。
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
    // 模型认为缺少条文：写入新的检索语句，条件边会据此回到 search。
    if (data.action === "search") return { usage, pendingQueries: data.queries };
    return { usage, draft: data, issues: [], revisions: rejected ? 1 : 0 };
  };

  // 节点四：用规则核对草稿。通过就生成最终回答；没通过且还有次数，就退回修改。
  const verify: NodeFn = async (state, config, { note }) => {
    emit(config, { name: "verify" });
    const { evidence, notes, asOf } = state;
    const draft = state.draft!;
    const issues = verifyDraft(draft, evidence, userTextOf(state.turns));
    note({ issues: issues.length });
    // 不设置 answer，条件边会把流程送回 analyze。
    if (issues.length > 0 && state.revisions < options.maxRevisions) return { issues };

    // 修改次数用完：删掉没通过的部分，只保留可靠的内容；剩下的不足以支撑结论时，整份不展示。
    const kept = pruneDraft(draft, issues);
    if (!kept) return { issues, answer: unverifiable(asOf, notes) };
    const removed = issues.length > 0 ? ["部分内容没有通过引用核验，已经删除，分析可能不完整。"] : [];
    return { issues, answer: buildAnswer(kept, evidence, asOf, [...notes, ...removed]) };
  };

  // 把节点连成图。条件边根据状态决定下一步：有 answer 就结束。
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

  /** 该 id 下是否保存着同一段对话未完成的运行。 */
  const resumable = async (thread: string, turns: ChatTurn[]): Promise<boolean> => {
    const saved = await graph.getState({ configurable: { thread_id: thread } });
    // next 非空表示还有没执行的节点；再比较对话内容，避免把旧状态接到另一个问题上。
    return saved.next.length > 0 && JSON.stringify((saved.values as Partial<AgentState>).turns) === JSON.stringify(turns);
  };

  return {
    version,
    async *run(turns, { signal, trace, threadId } = {}) {
      // 总超时与用户取消是两个信号，后面用 AbortSignal.any 合并。
      const timeout = AbortSignal.timeout(options.maxRunMs);
      // 版本号是 id 的一部分：不同版本的步骤或状态可能不同，所以要重新开始。
      const thread = checkpointer && threadId ? `${threadId}@${version}` : undefined;
      let state: AgentState | undefined;
      try {
        const resume = thread ? await resumable(thread, turns) : false;
        // 不能恢复的旧状态先清掉，避免和新的运行混在一起。
        if (thread && !resume) await checkpointer!.deleteThread(thread);
        const stream = await graph.stream(
          // 输入为 null 表示从保存的状态继续执行。
          resume ? null : { turns },
          {
            // "custom" 是节点推送的进度，"values" 是每一步之后的完整状态。
            streamMode: ["custom", "values"],
            recursionLimit: options.maxSteps,
            configurable: { ...(trace ? { [TRACE]: trace } : {}), ...(thread ? { thread_id: thread } : {}) },
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          },
        );
        for await (const [mode, chunk] of stream) {
          if (mode === "custom") yield { type: "step", step: chunk as Step };
          // 不断覆盖，循环结束时留下的就是最终状态。
          else state = chunk as AgentState;
        }
      } catch (cause) {
        // 只有总超时触发、并且用户没有取消时，才算超时错误。
        if (timeout.aborted && !signal?.aborted) {
          throw new AgentTimeoutError(`No answer within ${options.maxRunMs} ms`, { cause });
        }
        throw cause;
      }
      if (!state?.answer || !state.usage) throw new Error("Agent finished without an answer");
      // 保存的步骤含有用户的原话，现在已经用不到了。如果删除失败，之后的定期清理会处理。
      if (thread) await checkpointer!.deleteThread(thread).catch(() => {});
      yield { type: "answer", answer: state.answer, usage: state.usage, evidenceIds: state.evidence.map((e) => e.id) };
    },
  };
}

/**
 * 对影响模型工作的所有因素取一个短哈希：提示词模板（用固定样例渲染）、输出结构和各种限制。
 * 模型名称改为在每次调用时记录；verify.ts 中的规则检查不计入版本。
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

// 固定文案：模型写的文字不合格时使用。
const OUT_OF_SCOPE = "本系统只处理合同等民事法律问题，无法回答这个问题。";
const GENERIC_QUESTION = "请具体说明发生了什么事、什么时候发生的，以及你希望得到什么结果。";

/** 生成一个只有结论、没有分析要点的研究类回答。 */
function research(asOf: string[], conclusion: string, caveats: string[]): ResearchAnswer {
  return { kind: "research", asOf, conclusion, points: [], suggestions: [], caveats, sources: [] };
}

/** 没有检索到任何条文时的回答。 */
const noEvidence = (asOf: string[], notes: string[]) =>
  research(asOf, `本系统收录的法律中，没有找到在 ${asOf.join("、")} 有效的相关条文，无法给出有依据的结论。`, notes);

/** 草稿没通过核验、也没有可保留内容时的回答。 */
const unverifiable = (asOf: string[], notes: string[]) =>
  research(asOf, "生成的分析没有通过引用核验，因此不展示。可以换一种说法或补充事实后重试。", notes);

/** 把草稿转成最终回答：将 "E1" 这样的临时编号换成真实条文，并收集被引用的来源（每条只列一次）。 */
function buildAnswer(draft: Draft, evidence: LabelledEvidence[], asOf: string[], notes: string[]): ResearchAnswer {
  const byRef = new Map(evidence.map((e) => [e.ref, e]));
  const cited = new Map<string, LabelledEvidence>();
  const points = draft.points.map(({ text, citations }) => ({
    text,
    citations: citations.map(({ ref, quote }) => {
      // 这里一定能找到：verifyDraft 已经排除了引用不存在材料的要点。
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
    sources: [...cited.values()].map(toSource),
  };
}
