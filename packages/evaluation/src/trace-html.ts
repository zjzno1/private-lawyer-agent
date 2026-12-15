import type { LLMCallSpan, NodeSpan } from "@pla/shared";
import { formatRunsReport, type RunRow, type RunsSummary } from "./runs-report";

export type TracedRun = RunRow & { id: string };

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const dollars = (usd: number | null) => (usd === null ? "no price" : `$${usd.toFixed(4)}`);

/** Which runs are worth a look: every failure, then the slowest answers. */
export function pickRuns(runs: readonly TracedRun[], slowest: number): TracedRun[] {
  const failed = runs.filter((r) => r.outcome === "error");
  const rest = runs.filter((r) => r.outcome !== "error").sort((a, b) => b.latencyMs - a.latencyMs);
  return [...failed.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()), ...rest.slice(0, slowest)];
}

function callTitle(c: LLMCallSpan): string {
  const parts = [
    `${c.tier} model ${c.model ?? "?"}, thinking ${c.thinking}`,
    `${seconds(c.durationMs)}, ${c.attempts} attempt(s)`,
    `in ${c.inputTokens} (cached ${c.cachedInputTokens}), out ${c.outputTokens} (reasoning ${c.reasoningTokens})`,
    dollars(c.costUsd),
    c.finishReason === "length" ? "OUTPUT CUT OFF" : "",
    c.error ? `error ${c.error}` : "",
  ];
  return parts.filter(Boolean).join("\n");
}

/** One row per node, its model calls drawn inside it, on the time axis of the whole run. */
function waterfall(run: TracedRun): string {
  const total = Math.max(run.latencyMs, ...run.spans.map((s) => s.startMs + s.durationMs), 1);
  const at = (start: number, duration: number) =>
    `left:${((start / total) * 100).toFixed(2)}%;width:${Math.max((duration / total) * 100, 0.4).toFixed(2)}%`;
  const row = (s: NodeSpan) => {
    const detail = Object.entries(s.detail)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(", ");
    const calls = s.calls
      .map(
        (c) =>
          `<span class="call${c.error ? " failed" : ""}${c.finishReason === "length" ? " cut" : ""}" style="${at(c.startMs, c.durationMs)}" title="${escape(callTitle(c))}"></span>`,
      )
      .join("");
    return `<div class="row"><span class="name">${escape(s.name)}</span><span class="track"><span class="node${s.error ? " failed" : ""}" style="${at(s.startMs, s.durationMs)}" title="${escape(`${s.name} ${seconds(s.durationMs)}${s.error ? `, error ${s.error}` : ""}${detail ? `\n${detail}` : ""}`)}"></span>${calls}</span><span class="time">${seconds(s.durationMs)}</span></div>`;
  };
  const heading = [
    run.createdAt.toISOString().replace("T", " ").slice(0, 19),
    `version ${run.agentVersion}`,
    run.outcome + (run.errorCode ? ` (${run.errorCode})` : ""),
    seconds(run.latencyMs),
    dollars(run.costUsd),
  ];
  return `<section class="run${run.outcome === "error" ? " error" : ""}"><h3>${escape(heading.join(" · "))}</h3><p class="id">${escape(run.id)}</p>${run.spans.map(row).join("")}</section>`;
}

/**
 * A self-contained page for the operator: the text report, then a timeline of each chosen run. Runs hold no
 * questions or answers, so the page holds none either and can be shared to discuss performance.
 */
export function renderTraceHtml(summary: RunsSummary, runs: readonly TracedRun[]): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent runs</title>
<style>
:root { color-scheme: light dark; --bg: light-dark(#f8fafc, #0d1420); --surface: light-dark(#fff, #151e2d); --text: light-dark(#0f172a, #e6ebf2); --muted: light-dark(#475569, #a3b1c4); --border: light-dark(#cbd5e1, #334155); --node: light-dark(#c7d2fe, #2b3a67); --call: light-dark(#1e3a8a, #93b4ff); --bad: light-dark(#b91c1c, #fca5a5); --warn: light-dark(#b45309, #fbbf24); }
body { margin: 0 auto; max-width: 72rem; padding: 1.5rem; background: var(--bg); color: var(--text); font: 14px/1.5 system-ui, sans-serif; }
pre { overflow-x: auto; padding: 1rem; background: var(--surface); border: 1px solid var(--border); border-radius: 0.5rem; }
.legend span { display: inline-block; width: 1.5rem; height: 0.75rem; margin: 0 0.25rem 0 1rem; vertical-align: middle; border-radius: 2px; }
.run { margin: 1rem 0; padding: 0.75rem 1rem; background: var(--surface); border: 1px solid var(--border); border-radius: 0.5rem; }
.run.error { border-left: 4px solid var(--bad); }
h3 { margin: 0; font-size: 0.95rem; }
.id { margin: 0 0 0.5rem; color: var(--muted); font-size: 0.75rem; }
.row { display: grid; grid-template-columns: 6rem 1fr 4rem; gap: 0.5rem; align-items: center; height: 1.5rem; }
.name, .time { color: var(--muted); font-size: 0.8rem; }
.time { text-align: right; }
.track { position: relative; height: 1rem; }
.node, .call { position: absolute; top: 0; height: 100%; border-radius: 2px; }
.node { background: var(--node); }
.call { top: 25%; height: 50%; background: var(--call); }
.failed { background: var(--bad); }
.cut { outline: 2px solid var(--warn); }
</style>
</head>
<body>
<h1>Agent runs</h1>
<pre>${escape(formatRunsReport(summary))}</pre>
<h2>Timelines</h2>
<p class="legend">Hover a bar for details.<span style="background:var(--node)"></span>node<span style="background:var(--call)"></span>model call<span style="background:var(--bad)"></span>failed<span style="outline:2px solid var(--warn)"></span>output cut off</p>
${runs.length === 0 ? "<p>No runs.</p>" : runs.map(waterfall).join("\n")}
</body>
</html>
`;
}
