"use client";

import { LAW_SEARCH_LIMITS, type LawArticle, type LawSearchResult } from "@pla/shared";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { searchLaws } from "../../lib/law-client";
import { CopyButton } from "../copy-button";
import { Icon } from "../icons";
import { Shell } from "../shell";
import styles from "./laws.module.css";

const EXAMPLES = ["民法典第586条", "违约金 过分高于 损失", "合同法第114条"];

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; result: LawSearchResult; query: string }
  | { status: "error"; message: string };

/** 检索条件保存在地址栏中，所以结果可以收藏、分享，也能用“后退”返回。 */
function readAddress(): { q: string; asOf: string } {
  const params = new URLSearchParams(window.location.search);
  return { q: params.get("q") ?? "", asOf: params.get("asOf") ?? "" };
}

/** 查法条页面。 */
export function LawSearch() {
  const [q, setQ] = useState("");
  const [asOf, setAsOf] = useState("");
  const [state, setState] = useState<State>({ status: "idle" });
  const controller = useRef<AbortController | null>(null);

  /** 执行检索，并取消上一次还没完成的检索。push 为 true 时，在浏览器历史中新增一条记录。 */
  async function run(query: string, day: string, push: boolean) {
    const text = query.trim();
    if (!text) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    if (push) {
      const params = new URLSearchParams({ q: text, ...(day ? { asOf: day } : {}) });
      window.history.pushState(null, "", `?${params}`);
    }
    setState({ status: "loading" });
    try {
      const result = await searchLaws({ q: text, ...(day ? { asOf: day } : {}) }, current.signal);
      setState({ status: "done", result, query: text });
    } catch (err) {
      if (current.signal.aborted) return;
      setState({ status: "error", message: err instanceof Error ? err.message : "检索失败，请稍后再试。" });
    }
  }

  // 打开页面时，以及点击浏览器的前进、后退时，按照地址栏中的条件检索。
  useEffect(() => {
    const load = () => {
      const saved = readAddress();
      setQ(saved.q);
      setAsOf(saved.asOf);
      if (saved.q) void run(saved.q, saved.asOf, false);
      else setState({ status: "idle" });
    };
    load();
    window.addEventListener("popstate", load);
    return () => {
      window.removeEventListener("popstate", load);
      controller.current?.abort();
    };
  }, []);

  /** 点击示例：填入输入框并立即检索。 */
  function pick(text: string) {
    setQ(text);
    void run(text, asOf, true);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void run(q, asOf, true);
  }

  return (
    <Shell current="laws">
      <div className={styles.page}>
        <main className={styles.main}>
          <h1 className={styles.title}>查法条</h1>
          <p className={styles.lead}>按条文编号看原文，或用关键词找条文。失效的法律也能按当时的日期查。</p>
          <form className={styles.form} onSubmit={submit} role="search">
            <div className={styles.field}>
              <label htmlFor="law-query">关键词或条文</label>
              <input
                id="law-query"
                type="search"
                value={q}
                maxLength={LAW_SEARCH_LIMITS.maxQueryChars}
                placeholder="例如：民法典第586条，或 定金 上限"
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <div className={styles.field}>
              <label htmlFor="law-date">按哪一天的法律</label>
              <input id="law-date" type="date" value={asOf} min="1987-01-01" aria-describedby="law-date-hint" onChange={(e) => setAsOf(e.target.value)} />
            </div>
            <button type="submit" className={styles.button} disabled={!q.trim() || state.status === "loading"}>
              <Icon name="search" />
              {state.status === "loading" ? "检索中…" : "检索"}
            </button>
            <p id="law-date-hint" className={styles.hint}>
              不填为今天。旧合同请填签订或纠纷发生的日期。
            </p>
          </form>

          <section aria-live="polite" aria-busy={state.status === "loading"}>
            {state.status === "idle" && <Suggestions onPick={pick} />}
            {state.status === "loading" && <Skeleton />}
            {state.status === "error" && (
              <p role="alert" className={styles.error}>
                {state.message}
              </p>
            )}
            {state.status === "done" && <Results result={state.result} query={state.query} onPick={pick} />}
          </section>
        </main>
      </div>
    </Shell>
  );
}

/** 为结果预留位置，这样结果到达时页面不会跳动。 */
function Skeleton() {
  return (
    <div className={styles.skeleton} aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className={styles.card}>
          <span />
          <span />
          <span />
        </div>
      ))}
    </div>
  );
}

/** 还没有检索时显示的示例。 */
function Suggestions({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className={styles.empty}>
      <p>收录民法典、合同法、担保法、物权法、技术合同法及相关司法解释。可以这样查：</p>
      <ul className={styles.examples}>
        {EXAMPLES.map((text) => (
          <li key={text}>
            <button type="button" className={styles.chip} onClick={() => onPick(text)}>
              {text}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 检索结果，或者没有结果时的提示。 */
function Results({ result, query, onPick }: { result: LawSearchResult; query: string; onPick: (text: string) => void }) {
  if (result.articles.length === 0) {
    return (
      <div className={styles.empty}>
        <p>没有找到与“{query}”相关的条文。可以换成法律条文里的说法，或者只写几个关键词。</p>
        <ul className={styles.examples}>
          {EXAMPLES.map((text) => (
            <li key={text}>
              <button type="button" className={styles.chip} onClick={() => onPick(text)}>
                {text}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <>
      <p className={styles.summary}>
        {result.asOf} 的法律，{result.articles.length} 条结果
        {result.degraded && "（语义检索暂不可用，只按关键词匹配）"}
      </p>
      <ol className={styles.results}>
        {result.articles.map((article) => (
          <ArticleCard key={article.id} article={article} />
        ))}
      </ol>
    </>
  );
}

/** 一条条文的卡片。 */
function ArticleCard({ article }: { article: LawArticle }) {
  return (
    <li className={styles.card}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>
          {article.label}
          {/* 除了颜色还有文字，不只依赖颜色来表示状态。 */}
          {!article.inForce && <span className={styles.repealed}>当日不适用</span>}
        </h2>
        <CopyButton text={() => `${article.label}\n${article.text}`} label={`复制${article.label}`} />
      </div>
      <div className={styles.cardBody}>
        <p className={styles.meta}>
          {article.lawTitle}（{article.documentNumber}）{article.path.length > 0 && ` · ${article.path.join(" / ")}`}
        </p>
        <p className={styles.text}>{article.text}</p>
        <p className={styles.meta}>
          {article.effectiveFrom} 起施行{article.effectiveTo ? `，${article.effectiveTo} 起失效` : "，现行有效"}。{" "}
          <a href={article.sourceUrl} target="_blank" rel="noopener noreferrer">
            查看来源网页
          </a>
        </p>
      </div>
    </li>
  );
}
