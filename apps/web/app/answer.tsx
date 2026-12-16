import type { Answer as AnswerData, Citation as CitationData, ResearchAnswer, Source } from "@pla/shared";
import { citationId } from "../lib/evidence";
import { splitAtQuote } from "../lib/highlight";
import styles from "./chat.module.css";
import { Icon } from "./icons";

export function Answer({ answer, messageId }: { answer: AnswerData; messageId: string }) {
  switch (answer.kind) {
    case "notice":
      return <p className={styles.text}>{answer.text}</p>;
    case "clarification":
      return (
        <>
          <p className={styles.text}>需要先确认几点，才能找到对应的法律规定：</p>
          <ol className={styles.list}>
            {answer.questions.map((question) => (
              <li key={question}>{question}</li>
            ))}
          </ol>
          <p className={styles.note}>请在下方一并回答，不清楚的可以写“不知道”。</p>
        </>
      );
    case "research":
      return <Research answer={answer} messageId={messageId} />;
  }
}

function Research({ answer, messageId }: { answer: ResearchAnswer; messageId: string }) {
  const sources = new Map(answer.sources.map((s) => [s.id, s]));
  // The side panel leads to the first citation of each source.
  const first = new Map<string, CitationData>();
  for (const citation of answer.points.flatMap((p) => p.citations)) {
    if (!first.has(citation.sourceId)) first.set(citation.sourceId, citation);
  }
  return (
    <>
      <section className={styles.conclusion}>
        <h3 className={styles.sectionTitle}>结论</h3>
        <p className={styles.text}>{answer.conclusion}</p>
      </section>

      {answer.points.length > 0 && (
        <section>
          <h3 className={styles.sectionTitle}>分析</h3>
          <ol className={styles.points}>
            {answer.points.map((point, i) => (
              <li key={i}>
                <p className={styles.text}>{point.text}</p>
                {point.citations.map((citation, j) => {
                  const source = sources.get(citation.sourceId);
                  const id = first.get(citation.sourceId) === citation ? citationId(messageId, citation.sourceId) : undefined;
                  return source && <Citation key={j} id={id} citation={citation} source={source} />;
                })}
              </li>
            ))}
          </ol>
        </section>
      )}

      <TextList title="可以做的事" items={answer.suggestions} />
      <TextList title="注意" items={answer.caveats} />
      <p className={styles.note}>
        检索的是 {answer.asOf.join("、")} 有效的法律。引文已与条文原文逐字核对，但分析由 AI 生成，可能有误。
      </p>
    </>
  );
}

function TextList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <section>
      <h3 className={styles.sectionTitle}>{title}</h3>
      <ul className={styles.list}>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

/** The quote is always visible; opening it shows the whole article, so the context can be checked. */
function Citation({ id, citation, source }: { id: string | undefined; citation: CitationData; source: Source }) {
  const parts = splitAtQuote(source.text, citation.quote);
  return (
    <details id={id} className={styles.citation}>
      <summary>
        <Icon name="chevron" className={styles.chevron} />
        <span className={styles.citationLabel}>{citation.label}</span>
        {source.effectiveTo && <span className={styles.repealed}>已失效</span>}
        <q className={styles.quote}>{citation.quote}</q>
      </summary>
      <div className={styles.source}>
        <p className={styles.sourceMeta}>
          {source.lawTitle}（{source.documentNumber}）
          {/* Some interpretations are not divided into chapters. */}
          {source.path.length > 0 && (
            <>
              <br />
              {source.path.join(" / ")}
            </>
          )}
        </p>
        <p className={styles.text}>
          {parts ? (
            <>
              {parts[0]}
              <mark>{parts[1]}</mark>
              {parts[2]}
            </>
          ) : (
            source.text
          )}
        </p>
        <p className={styles.sourceMeta}>
          {source.effectiveFrom} 起施行{source.effectiveTo && `，${source.effectiveTo} 起失效`}。{" "}
          <a href={source.sourceUrl} target="_blank" rel="noopener noreferrer">
            查看来源网页
          </a>
        </p>
      </div>
    </details>
  );
}
