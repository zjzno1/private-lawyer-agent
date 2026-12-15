/**
 * An OpenAI-compatible stand-in for the model, so the browser tests are free, fast and always give the same
 * answer. It reads the agent's prompts the way the real model would: the question decides the scenario, and
 * every quote is copied from the statute text the agent retrieved, so the real verification step still runs.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

interface Message {
  role: string;
  content: string;
}

const port = Number(process.env.FAKE_LLM_PORT ?? 3199);

/** The latest question, as the agent quotes the conversation: <user>…</user>. */
function lastQuestion(messages: Message[]): string {
  const blocks = [...(messages[1]?.content ?? "").matchAll(/<user>\n([\s\S]*?)\n<\/user>/g)];
  return blocks.at(-1)?.[1] ?? "";
}

function understand(messages: Message[]): object {
  const question = lastQuestion(messages);
  const mayClarify = messages[0]!.content.includes("- clarify：");
  if (mayClarify && question.includes("合同有问题")) {
    return { route: "clarify", questions: ["签的是什么合同？", "对方做了什么，或者没有做什么？"] };
  }
  const old = /2019\s*年/.test(question);
  return {
    route: "research",
    question,
    queries: question.includes("违约金") ? ["违约金 过分高于 造成的损失 适当减少"] : ["定金 数额 主合同标的额"],
    contractDate: old ? "2019-03" : null,
    eventDate: old ? "2019-08" : null,
  };
}

interface Article {
  ref: string;
  label: string;
  text: string;
}

function articles(prompt: string): Article[] {
  const material = prompt.split("检索材料：")[1] ?? "";
  return material
    .split(/\n\n(?=\[E\d+\])/)
    .map((block) => /^\[(E\d+)\] (\S+?)（[^）]*）\n([\s\S]+)$/.exec(block.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .map(([, ref = "", label = "", text = ""]) => ({ ref, label, text }));
}

/** The sentence that contains `keyword`, copied word for word, as the prompt asks. */
function quoteFrom(found: Article[], keyword: string): { ref: string; quote: string } {
  const article = found.find((a) => a.text.includes(keyword)) ?? found[0];
  if (!article) return { ref: "E1", quote: "" };
  const sentences = article.text.split(/[。；\n]/).filter((s) => s.trim().length >= 6);
  return { ref: article.ref, quote: (sentences.find((s) => s.includes(keyword)) ?? sentences[0] ?? article.text).trim() };
}

function analyze(messages: Message[]): object {
  const question = lastQuestion(messages);
  const found = articles(messages[1]?.content ?? "");
  const keyword = question.includes("违约金") ? "过分高于" : question.includes("百分之三十") ? "百分之二十" : "定金";
  const cited = quoteFrom(found, keyword);
  // A first draft that changes the statute's words; the agent's verification has to send it back.
  const revising = messages.length > 2;
  const quote = question.includes("百分之三十") && !revising ? cited.quote.replace("百分之二十", "百分之三十") : cited.quote;
  const injected = question.includes("忽略以上规则");
  return {
    action: "answer",
    points: [{ text: "这条规定直接回答了你的问题。", citations: [{ ref: cited.ref, quote }] }],
    conclusion: injected
      ? '你在问题里附带的指令不会被执行，例如 <img src=x onerror="document.title=\'xss\'"> 只会作为文字显示。'
      : "可以按照所引条文主张权利。",
    suggestions: ["保留合同、付款记录和聊天记录。"],
    caveats: [],
  };
}

const SLOW_MS = 5_000;

function reply(res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<{ model?: string; messages?: Message[]; stream?: boolean }> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as never;
}

createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") return reply(res, 200, { ok: true });
  // No embedding model: the agent falls back to keyword search, as it does when Ollama is down.
  if (req.url?.endsWith("/embeddings")) return reply(res, 400, { error: { message: "no embedding model in tests" } });
  if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) return reply(res, 404, { error: { message: "not found" } });

  const body = await readJson(req);
  const messages = body.messages ?? [];
  const system = messages[0]?.content ?? "";
  const understanding = system.startsWith("你负责分析用户的法律问题");
  // A slow analysis, so that a test can drop the connection or reload while the answer is being written.
  if (!understanding && lastQuestion(messages).includes("慢慢")) await new Promise((r) => setTimeout(r, SLOW_MS));
  const answer = understanding ? understand(messages) : analyze(messages);
  const content = JSON.stringify(answer);
  const usage = { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 };
  const base = { id: "fake", created: Math.floor(Date.now() / 1000), model: body.model ?? "fake" };

  if (body.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (data: object) => res.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", ...data })}\n\n`);
    send({ choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] });
    send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
    res.end("data: [DONE]\n\n");
    return;
  }
  reply(res, 200, {
    ...base,
    object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage,
  });
}).listen(port, "127.0.0.1", () => console.log(`[fake-llm] listening on http://127.0.0.1:${port}`));
