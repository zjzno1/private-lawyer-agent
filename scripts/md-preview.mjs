#!/usr/bin/env node
// 本地 Markdown 预览：左侧目录树，右侧渲染内容。零依赖，只读，仅监听 127.0.0.1。
// 用法：node scripts/md-preview.mjs [根目录=当前目录] [--port 4000] [--open 自动打开浏览器]
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const IGNORED_DIRS = new Set([
  "node_modules", ".git", ".claude", ".next", ".pnpm-store", "dist", "out", "coverage", ".models", ".turbo",
]);

// 响应头中带上根目录，用来判断端口上已有的服务是不是同一个预览。
const ROOT_HEADER = "x-md-preview-root";

// 允许读取的文件类型，其余一律拒绝。
const MIME = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".svg": "image/svg+xml", ".webp": "image/webp", ".md": "text/plain; charset=utf-8",
};

/** 把请求里的相对路径解析到 root 内；越界、绝对路径返回 null。 */
export function resolveSafe(root, rel) {
  if (typeof rel !== "string" || rel === "" || rel.includes("\0")) return null;
  const abs = path.resolve(root, rel);
  const relBack = path.relative(root, abs);
  if (relBack === "" || relBack.startsWith("..") || path.isAbsolute(relBack)) return null;
  return abs;
}

/** 递归收集 .md 文件，返回按路径排序的相对路径（/ 分隔）。 */
export async function listMarkdown(root, dir = root, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out; // 无权限或已删除的目录直接跳过
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!IGNORED_DIRS.has(e.name)) await listMarkdown(root, path.join(dir, e.name), out);
    } else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) {
      out.push(path.relative(root, path.join(dir, e.name)).split(path.sep).join("/"));
    }
  }
  if (dir === root) out.sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  return out;
}

/** 创建预览服务：/ 返回页面，/api/tree 返回文件列表，/api/file 和 /raw 返回文件内容。 */
export function createPreviewServer(root) {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (code, body, type = "text/plain; charset=utf-8") => {
      res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(body);
    };
    try {
      if (url.pathname === "/") {
        res.setHeader(ROOT_HEADER, encodeURIComponent(root));
        return send(200, PAGE, "text/html; charset=utf-8");
      }
      if (url.pathname === "/api/tree") return send(200, JSON.stringify(await listMarkdown(root)), "application/json");
      if (url.pathname === "/api/file" || url.pathname === "/raw") {
        const abs = resolveSafe(root, url.searchParams.get("path") ?? "");
        if (!abs) return send(400, "非法路径");
        const ext = path.extname(abs).toLowerCase();
        if (!(ext in MIME)) return send(415, "不支持的文件类型");
        const info = await stat(abs).catch(() => null);
        if (!info?.isFile()) return send(404, "文件不存在");
        return send(200, await readFile(abs), MIME[ext]);
      }
      send(404, "Not Found");
    } catch (err) {
      send(500, String(err?.message ?? err));
    }
  });
}

// 预览页面，HTML、样式和脚本都写在这一个字符串中。注意其中的反斜杠需要写两遍。
const PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Markdown 预览</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/github-markdown-css@5.8.1/github-markdown.min.css">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.11.1/styles/github.min.css">
<style>
  :root { --bg:#fff; --side:#f6f8fa; --line:#d0d7de; --fg:#1f2328; --muted:#656d76; --active:#ddf4ff; --accent:#0969da; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0d1117; --side:#161b22; --line:#30363d; --fg:#e6edf3; --muted:#8d96a0; --active:#1f2d3d; --accent:#4493f8; }
  }
  * { box-sizing:border-box; }
  body { margin:0; display:flex; height:100vh; background:var(--bg); color:var(--fg); font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif; }
  aside { width:300px; min-width:200px; max-width:60vw; resize:horizontal; overflow:auto; background:var(--side); border-right:1px solid var(--line); display:flex; flex-direction:column; }
  aside header { position:sticky; top:0; background:var(--side); padding:12px; border-bottom:1px solid var(--line); }
  aside input { width:100%; padding:6px 8px; border:1px solid var(--line); border-radius:6px; background:var(--bg); color:var(--fg); }
  #count { color:var(--muted); font-size:12px; margin-top:6px; }
  #tree { padding:6px 0 24px; }
  details > summary { cursor:pointer; padding:3px 12px; color:var(--muted); font-weight:600; list-style:none; user-select:none; }
  details > summary::before { content:"▸ "; } details[open] > summary::before { content:"▾ "; }
  details details { margin-left:12px; }
  a.file { display:block; padding:3px 12px 3px 24px; color:var(--fg); text-decoration:none; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; border-radius:4px; }
  a.file:hover { background:var(--line); } a.file { user-select:none; } a.file.active { background:var(--active); color:var(--accent); font-weight:600; }
  main { flex:1; overflow:auto; }
  #bar { position:sticky; top:0; background:var(--bg); z-index:1; }
  #tabs { display:flex; overflow-x:auto; background:var(--side); border-bottom:1px solid var(--line); scrollbar-width:thin; }
  #tabs:empty { display:none; }
  .tab { display:flex; align-items:center; gap:6px; flex:none; max-width:240px; padding:6px 6px 6px 12px; border-right:1px solid var(--line); color:var(--muted); cursor:pointer; user-select:none; border-top:2px solid transparent; }
  .tab:hover { color:var(--fg); }
  .tab.active { background:var(--bg); color:var(--fg); border-top-color:var(--accent); margin-bottom:-1px; }
  .tab.preview .name { font-style:italic; }
  .tab .name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .tab .dir { color:var(--muted); font-size:11px; margin-left:4px; }
  .tab button { border:0; background:none; color:inherit; cursor:pointer; width:20px; height:20px; border-radius:4px; line-height:1; font-size:14px; padding:0; opacity:.6; }
  .tab button:hover { background:var(--line); opacity:1; }
  #path { padding:6px 32px; border-bottom:1px solid var(--line); color:var(--muted); font-size:12px; }
  .markdown-body { max-width:980px; padding:24px 32px 80px; background:transparent; }
  @media (max-width:700px) { body { flex-direction:column; } aside { width:100%; max-width:none; height:40vh; resize:none; } .markdown-body, #path { padding-left:16px; padding-right:16px; } }
</style>
</head>
<body>
<aside>
  <header><input id="q" placeholder="筛选文件名…" autocomplete="off"><div id="count"></div></header>
  <nav id="tree"></nav>
</aside>
<main><div id="bar"><div id="tabs" role="tablist"></div><div id="path">单击文件预览，双击固定为页签</div></div><article id="content" class="markdown-body"></article></main>
<script src="https://cdn.jsdelivr.net/npm/marked@15.0.12/marked.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/dompurify@3.2.6/dist/purify.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.11.1/highlight.min.js"></script>
<script>
let files = [], current = "";
// 页签：pinned=false 的是"预览页签"（斜体），最多一个，单击其它文件时被替换；双击固定
let tabs = [];
const STORE = "md-preview-tabs";
function saveTabs() { try { localStorage.setItem(STORE, JSON.stringify({ tabs, current })); } catch {} }
function loadTabs() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) || "null");
    if (v && Array.isArray(v.tabs)) return v;
  } catch {}
  return null;
}
function rememberScroll() {
  const t = tabs.find((x) => x.path === current);
  if (t) t.scroll = document.querySelector("main").scrollTop;
}
/** 打开文件到页签：已打开则激活；否则替换现有预览页签，或在当前页签后新增 */
function openTab(p, pin) {
  let t = tabs.find((x) => x.path === p);
  if (!t) {
    t = { path: p, pinned: false, scroll: 0 };
    const pi = tabs.findIndex((x) => !x.pinned);
    if (pi >= 0) tabs[pi] = t;
    else { const ci = tabs.findIndex((x) => x.path === current); tabs.splice(ci + 1, 0, t); }
  }
  if (pin) t.pinned = true;
  drawTabs(); saveTabs();
}
function pinTab(p) { const t = tabs.find((x) => x.path === p); if (t && !t.pinned) { t.pinned = true; drawTabs(); saveTabs(); } }
function closeTab(p) {
  const i = tabs.findIndex((x) => x.path === p);
  if (i < 0) return;
  tabs.splice(i, 1);
  if (p === current) {
    const next = tabs[i] ?? tabs[i - 1];
    if (next) location.hash = "#" + encodeURIComponent(next.path);
    else { current = ""; history.replaceState(null, "", location.pathname); $("content").innerHTML = ""; $("path").textContent = "单击文件预览，双击固定为页签"; markActive(); }
  }
  drawTabs(); saveTabs();
}
function drawTabs() {
  const names = tabs.map((t) => t.path.split("/").at(-1));
  $("tabs").innerHTML = tabs.map((t, i) => {
    const dup = names.filter((n) => n === names[i]).length > 1;
    const parent = t.path.split("/").slice(-2, -1)[0] || "/";
    return '<div class="tab' + (t.path === current ? " active" : "") + (t.pinned ? "" : " preview") + '" role="tab" data-path="' + esc(t.path) + '" title="' + esc(t.path) + (t.pinned ? "" : "（预览，双击固定）") + '">'
      + '<span class="name">' + esc(names[i]) + (dup ? '<span class="dir">' + esc(parent) + "</span>" : "") + "</span>"
      + '<button aria-label="关闭" data-close="1">×</button></div>';
  }).join("");
  // 只横向滚动页签栏；scrollIntoView 会连带滚动 main，打乱滚动位置记忆
  const bar = $("tabs"), act = bar.querySelector(".tab.active");
  if (act) {
    if (act.offsetLeft < bar.scrollLeft) bar.scrollLeft = act.offsetLeft;
    else if (act.offsetLeft + act.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = act.offsetLeft + act.offsetWidth - bar.clientWidth;
  }
}
const $ = (id) => document.getElementById(id);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;" }[c]));

function buildTree(list) {
  const root = {};
  for (const f of list) {
    const parts = f.split("/"); let node = root;
    for (const p of parts.slice(0, -1)) node = node[p + "/"] ??= {};
    node[parts.at(-1)] = f;
  }
  return root;
}
function renderTree(node, filtering) {
  const keys = Object.keys(node).sort((a, b) => (b.endsWith("/") - a.endsWith("/")) || a.localeCompare(b, "zh-Hans-CN"));
  return keys.map((k) => typeof node[k] === "string"
    ? '<a class="file" href="#' + encodeURIComponent(node[k]) + '" data-path="' + esc(node[k]) + '" title="' + esc(node[k]) + '">' + esc(k) + "</a>"
    : "<details" + (filtering || isAncestor(k, node) ? " open" : "") + "><summary>" + esc(k.slice(0, -1)) + "</summary>" + renderTree(node[k], filtering) + "</details>"
  ).join("");
}
function isAncestor(k, parent) { return current !== "" && containsPath(parent[k]); }
function containsPath(node) { return Object.values(node).some((v) => typeof v === "string" ? v === current : containsPath(v)); }
function drawTree() {
  const q = $("q").value.trim().toLowerCase();
  const list = q ? files.filter((f) => f.toLowerCase().includes(q)) : files;
  $("tree").innerHTML = renderTree(buildTree(list), !!q) || '<div id="count" style="padding:12px">没有匹配的文件</div>';
  $("count").textContent = list.length + " / " + files.length + " 个 md 文件";
  markActive();
}
function markActive() {
  document.querySelectorAll("a.file").forEach((a) => a.classList.toggle("active", a.dataset.path === current));
  const active = document.querySelector("a.file.active");
  for (let d = active?.parentElement.closest("details"); d; d = d.parentElement.closest("details")) d.open = true;
  active?.scrollIntoView({ block: "nearest" });
}
function dirOf(p) { return p.includes("/") ? p.slice(0, p.lastIndexOf("/") + 1) : ""; }
function joinRel(base, rel) {
  const out = [];
  for (const seg of (base + rel).split("/")) { if (seg === "..") out.pop(); else if (seg !== "." && seg !== "") out.push(seg); }
  return out.join("/");
}
let loadSeq = 0;
async function open(p, anchor) {
  rememberScroll();
  current = p; markActive(); drawTabs(); saveTabs();
  $("path").textContent = p;
  const seq = ++loadSeq;
  const res = await fetch("/api/file?path=" + encodeURIComponent(p));
  const text = await res.text();
  if (seq !== loadSeq) return; // 已切到别的页签，丢弃过期结果
  if (!res.ok) { $("content").innerHTML = "<p>加载失败：" + esc(text) + "</p>"; return; }
  let md = text;
  md = md.replace(/^---\\n[\\s\\S]*?\\n---\\n/, ""); // 去掉 front matter
  $("content").innerHTML = DOMPurify.sanitize(marked.parse(md, { gfm: true }));
  const base = dirOf(p);
  $("content").querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") || "";
    if (src && !/^(https?:|data:|\\/)/.test(src)) img.src = "/raw?path=" + encodeURIComponent(joinRel(base, decodeURI(src)));
  });
  $("content").querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href");
    const m = href.match(/^([^#]+\\.md)(#.*)?$/i);
    if (m && !/^https?:/.test(href)) a.setAttribute("href", "#" + encodeURIComponent(joinRel(base, decodeURI(m[1]))) + (m[2] ? "::" + m[2].slice(1) : ""));
    else if (/^https?:/.test(href)) a.target = "_blank";
    else if (href.startsWith("#")) a.addEventListener("click", (e) => { e.preventDefault(); scrollToHeading(href.slice(1)); });
  });
  $("content").querySelectorAll("h1,h2,h3,h4,h5,h6").forEach((h) => { h.id = slug(h.textContent); });
  $("content").querySelectorAll("pre code").forEach((el) => window.hljs?.highlightElement(el));
  if (anchor) scrollToHeading(anchor); else document.querySelector("main").scrollTop = tabs.find((x) => x.path === p)?.scroll ?? 0;
}
function slug(t) { return t.trim().toLowerCase().replace(/[^\\p{L}\\p{N}\\s-]/gu, "").replace(/\\s+/g, "-"); }
function scrollToHeading(id) { document.getElementById(decodeURIComponent(id))?.scrollIntoView(); }
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (!h) return;
  const [p, anchor] = h.split("::");
  if (p !== current) rememberScroll();
  openTab(p, false);
  if (p !== current) open(p, anchor); else if (anchor) scrollToHeading(anchor);
}
$("q").addEventListener("input", drawTree);
// 目录：单击走 href（预览页签），双击固定
$("tree").addEventListener("dblclick", (e) => { const a = e.target.closest("a.file"); if (a) openTab(a.dataset.path, true); }); // hashchange 异步，此时页签可能还没建，直接以固定状态打开
$("tabs").addEventListener("click", (e) => {
  const tab = e.target.closest(".tab"); if (!tab) return;
  if (e.target.closest("[data-close]")) closeTab(tab.dataset.path);
  else if (tab.dataset.path !== current) location.hash = "#" + encodeURIComponent(tab.dataset.path);
});
$("tabs").addEventListener("dblclick", (e) => { const tab = e.target.closest(".tab"); if (tab && !e.target.closest("[data-close]")) pinTab(tab.dataset.path); });
$("tabs").addEventListener("auxclick", (e) => { const tab = e.target.closest(".tab"); if (tab && e.button === 1) { e.preventDefault(); closeTab(tab.dataset.path); } });
addEventListener("beforeunload", () => { rememberScroll(); saveTabs(); });
addEventListener("hashchange", route);
(async () => {
  files = await (await fetch("/api/tree")).json();
  const saved = loadTabs();
  if (saved) {
    const exists = new Set(files);
    tabs = saved.tabs.filter((t) => t && exists.has(t.path)).map((t) => ({ path: t.path, pinned: !!t.pinned, scroll: Number(t.scroll) || 0 }));
    if (!location.hash && exists.has(saved.current)) history.replaceState(null, "", "#" + encodeURIComponent(saved.current));
  }
  if (!location.hash) {
    const first = files.find((f) => /^readme\\.md$/i.test(f)) ?? files[0];
    if (first) history.replaceState(null, "", "#" + encodeURIComponent(first));
  }
  route(); drawTree();
})();
</script>
</body>
</html>`;

/** 该地址上是否已有预览服务在跑，且预览的是同一个根目录。 */
export async function isSamePreview(url, root) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    await res.body?.cancel();
    return res.headers.get(ROOT_HEADER) === encodeURIComponent(root);
  } catch {
    return false;
  }
}

/** 用系统默认浏览器打开网址，支持 macOS、Windows 和 Linux。 */
function openBrowser(url) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : ["xdg-open", [url]];
  const child = spawn(cmd, args, { stdio: "ignore", detached: true });
  child.on("error", () => console.error(`无法自动打开浏览器，请手动访问 ${url}`));
  child.unref();
}

// 直接运行时启动服务；被测试 import 时不启动
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { port: { type: "string", default: "4000" }, open: { type: "boolean", default: false } },
  });
  const port = Number(values.port);
  const root = path.resolve(positionals[0] ?? process.cwd());
  const url = `http://localhost:${port}`;
  const server = createPreviewServer(root);
  server.on("error", async (err) => {
    if (err.code === "EADDRINUSE" && (await isSamePreview(`http://127.0.0.1:${port}`, root))) {
      console.log(`预览已在运行：${url}`);
      if (values.open) openBrowser(url);
      return;
    }
    console.error(err.code === "EADDRINUSE" ? `端口 ${port} 已被其他程序占用，请用 --port 换一个端口` : err.message);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`Markdown 预览：${url}  （根目录 ${root}，按 Ctrl+C 停止）`);
    if (values.open) openBrowser(url);
  });
}
