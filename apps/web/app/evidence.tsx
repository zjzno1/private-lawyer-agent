import type { ResearchAnswer } from "@pla/shared";
import { citationId, citedSources } from "../lib/evidence";
import styles from "./evidence.module.css";
import { Icon } from "./icons";

/** Opens the citation in the answer and moves there. */
function show(id: string): void {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLDetailsElement)) return;
  el.open = true;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.querySelector("summary")?.focus({ preventScroll: true });
  el.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
}

interface Props {
  messageId: string;
  answer: ResearchAnswer;
  onClose: () => void;
}

/** The statutes behind one answer, beside the conversation. Wide screens only. */
export function Evidence({ messageId, answer, onClose }: Props) {
  const sources = citedSources(answer);
  return (
    <aside className={styles.panel} aria-labelledby="evidence-title">
      <div className={styles.head}>
        <h2 id="evidence-title" className={styles.title}>
          引用的法条
          <span className={styles.count}>{sources.length} 条</span>
        </h2>
        <button type="button" className={styles.close} aria-label="关闭引用的法条" title="关闭" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <ul className={styles.sources}>
        {sources.map((source) => (
          <li key={source.id}>
            <button type="button" className={styles.source} onClick={() => show(citationId(messageId, source.id))}>
              <span className={styles.label}>
                {source.label}
                {source.effectiveTo && <span className={styles.repealed}>已失效</span>}
              </span>
              <span className={styles.excerpt}>{source.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
