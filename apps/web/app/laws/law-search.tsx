"use client";

import { LAW_SEARCH_LIMITS, type LawArticle, type LawSearchResult } from "@pla/shared";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { searchLaws } from "../../lib/law-client";
import styles from "./laws.module.css";

const EXAMPLES = ["民法典第586条", "违约金 过分高于 损失", "合同法第114条"];

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; result: LawSearchResult; query: string }
  | { status: "error"; message: string };

/** The search lives in the address, so a result can be bookmarked, shared and reached with "back". */
function readAddress(): { q: string; asOf: string } {
  const params = new URLSearchParams(window.location.search);
  return { q: params.get("q") ?? "", asOf: params.get("asOf") ?? "" };
}

export function LawSearch() {
  const [q, setQ] = useState("");
  const [asOf, setAsOf] = useState("");
  const [state, setState] = useState<State>({ status: "idle" });
  const controller = useRef<AbortController | null>(null);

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

  function pick(text: string) {
    setQ(text);
    void run(text, asOf, true);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void run(q, asOf, true);
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title}>查法条</h1>
        <Link href="/" className={styles.link}>
          返回提问
        </Link>
      </header>

      <main className={styles.main}>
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
            <input id="law-date" type="date" value={asOf} min="1987-01-01" onChange={(e) => setAsOf(e.target.value)} />
            <span className={styles.hint}>不填为今天。旧合同请填签订或纠纷发生的日期。</span>
          </div>
          <button type="submit" className={styles.button} disabled={!q.trim() || state.status === "loading"}>
            {state.status === "loading" ? "检索中…" : "检索"}
          </button>
        </form>

        <section aria-live="polite" aria-busy={state.status === "loading"}>
          {state.status === "idle" && <Suggestions onPick={pick} />}
          {state.status === "error" && (
            <p role="alert" className={styles.error}>
              {state.message}
            </p>
          )}
          {state.status === "done" && <Results result={state.result} query={state.query} onPick={pick} />}
        </section>
      </main>
    </div>
  );
}

function Suggestions({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className={styles.empty}>
      <p>输入条文编号可以直接查看原文；输入关键词会找出最相关的条文。收录民法典、合同法、担保法、物权法及相关司法解释，失效的法律也能按当时的日期查。</p>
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

function ArticleCard({ article }: { article: LawArticle }) {
  return (
    <li className={styles.card}>
      <h2 className={styles.cardTitle}>
        {article.label}
        {/* Text as well as colour, so the status does not rely on colour alone. */}
        {!article.inForce && <span className={styles.repealed}>当日不适用</span>}
      </h2>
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
    </li>
  );
}
