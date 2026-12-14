import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildArticles } from "../src/build";
import { applyCorrections } from "../src/corrections";
import { extractParagraphs, normalizeLine } from "../src/extract";
import type { ArticleRecord, Source } from "../src/manifest";
import { parseArticles } from "../src/parse";
import { findProblems } from "../src/quality";

describe("extractParagraphs", () => {
  it("reads one container only, ignoring a hidden copy, source line breaks and entities", () => {
    const html = `
      <div class="desktop"><p>&#12288;&#12288;<b>第一条</b>&emsp;甲\n方。</p><p>&nbsp;</p><script>x()</script><p>（一）乙；<br/>(二)丙。</p></div>
      <div class="mobile"><p>第一条 甲方。</p></div>`;
    expect(extractParagraphs(html, ".desktop")).toEqual(["第一条 甲 方。", "（一）乙；", "（二）丙。"]);
  });

  it("reads headings in document order, without repeating paragraphs a heading wraps", () => {
    const html = `<div class="t">
      <div class="mw-heading"><h2>第一章&#12288;总则</h2></div><p>第一条 甲。</p>
      <h2><a name="x">第二章&#12288;抵押</a><p><strong>第一节&#12288;一般规定</strong></p><p>第二条 乙。</p></h2>
      <h3>第三章<br/>附则</h3></div>`;
    expect(extractParagraphs(html, ".t")).toEqual([
      "第一章 总则",
      "第一条 甲。",
      "第二章 抵押",
      "第一节 一般规定",
      "第二条 乙。",
      "第三章",
      "附则",
    ]);
  });

  it("reads text written straight into the container, one line per <br>, between paragraphs", () => {
    const html = `<div class="t"><div><strong>某解释</strong></div><p>为了……，制定本解释。</p>
      &#12288;&#12288;一、一般规定<br>
      &#12288;&#12288;第一条<span>甲。</span><br>
      &#12288;&#12288;乙。<br>
      <p>第二条 丙。</p>尾</div>`;
    expect(extractParagraphs(html, ".t")).toEqual(["某解释", "为了……，制定本解释。", "一、一般规定", "第一条甲。", "乙。", "第二条 丙。", "尾"]);
  });

  it("fails when the selector is missing or ambiguous", () => {
    expect(() => extractParagraphs("<p>x</p>", ".text")).toThrow("matched 0");
    expect(() => extractParagraphs('<i class="t"></i><i class="t"></i>', ".t")).toThrow("matched 2");
  });

  it("normalizes punctuation but leaves words and digits alone", () => {
    expect(normalizeLine("\u3000(包括电报);1999年,１％ ")).toBe("（包括电报）；1999年，１％");
  });
});

describe("parseArticles", () => {
  it("skips the table of contents and tracks nested headings", () => {
    const lines = [
      "中华人民共和国某法",
      "目录",
      "第一编 总则",
      "第一章 基本规定",
      "附则",
      "第一编 总则",
      "第一章 基本规定",
      "第一条 甲。",
      "第二章 主体",
      "第一节 自然人",
      "第二条 乙：",
      "（一）丙；",
      "（二）丁。",
      "前款规定适用于戊。",
      "第二编 合同",
      "第一分编 通则",
      "第一章 一般规定",
      "第三条 己。",
      "附 则",
      "第四条 庚。",
    ];
    expect(parseArticles(lines)).toEqual([
      { number: 1, path: ["第一编 总则", "第一章 基本规定"], text: "甲。" },
      { number: 2, path: ["第一编 总则", "第二章 主体", "第一节 自然人"], text: "乙：\n（一）丙；\n（二）丁。\n前款规定适用于戊。" },
      { number: 3, path: ["第二编 合同", "第一分编 通则", "第一章 一般规定"], text: "己。" },
      { number: 4, path: ["附则"], text: "庚。" },
    ]);
  });

  it("does not mistake a reference at the start of a paragraph for a heading", () => {
    const [article] = parseArticles(["一、一般规定", "第一条 甲。", "依照第二条的规定处理。"]);
    expect(article?.text).toBe("甲。\n依照第二条的规定处理。");
    expect(article?.path).toEqual(["一、一般规定"]);
  });

  it("stops at the end marker and rejects inserted articles", () => {
    expect(parseArticles(["第一条 甲。", "相关链接", "新闻"], "相关链接")[0]?.text).toBe("甲。");
    expect(() => parseArticles(["第一条之一 甲。"])).toThrow("Unsupported article label");
  });
});

const article = (number: number, text = "甲。"): ArticleRecord => ({ number, path: ["总则"], text });

describe("applyCorrections", () => {
  const fix = (number: number, from: string, to: string) => ({ reason: "r", consulted: ["u"], articles: [{ number, from, to }] });

  it("replaces only the listed article", () => {
    expect(applyCorrections([article(1), article(2)], fix(2, "甲。", "乙。"))).toEqual([article(1), article(2, "乙。")]);
  });

  it("refuses to patch text that has changed, or an article that does not exist", () => {
    expect(() => applyCorrections([article(1)], fix(1, "旧。", "乙。"))).toThrow("does not match");
    expect(() => applyCorrections([article(1)], fix(9, "甲。", "乙。"))).toThrow("unknown articles: 9");
  });
});

describe("findProblems", () => {
  it("accepts clean text, including words that also appear in page chrome", () => {
    expect(findProblems([article(1, "打印遗嘱应当有两个以上见证人。"), article(2, "按照市场报价利率（LPR）计算。")], 2)).toEqual([]);
  });

  it.each([
    ["missing article", [article(1), article(3)], "expected number 2"],
    ["wrong count", [article(1)], "expected 2 articles"],
    ["empty text", [article(1), article(2, "")], "empty"],
    ["page residue", [article(1), article(2, "责任编辑：某人。")], "residue"],
    ["broken characters", [article(1), article(2, "合同�成立。")], "unexpected character"],
    ["cut-off sentence", [article(1), article(2, "当事人应当")], "closing punctuation"],
    ["merged articles", [article(1), article(2, "甲。第三条要约可以撤销。")], "article label"],
  ])("reports a %s", (_name, articles, message) => {
    expect(findProblems(articles, 2).join("\n")).toContain(message);
  });

  it("requires headings unless the text has none, and then forbids them", () => {
    const flat = [
      { number: 1, path: [], text: "甲。" },
      { number: 2, path: [], text: "乙。" },
    ];
    expect(findProblems(flat, 2).join("\n")).toContain("article 1: no heading");
    expect(findProblems(flat, 2, { noHeadings: true })).toEqual([]);
    expect(findProblems([article(1), article(2)], 2, { noHeadings: true }).join("\n")).toContain("unexpected heading");
  });
});

describe("buildArticles", () => {
  const html = Buffer.from('<div class="t"><p>总则</p><p>第一条 甲。</p></div>');
  const entry = (sha256: string) =>
    ({ version: { id: "x", articleCount: 1 }, source: { file: "x.html", selector: ".t", sha256 } }) as Source;

  it("builds from a page whose hash matches the manifest and rejects any other page", () => {
    const sha256 = createHash("sha256").update(html).digest("hex");
    expect(buildArticles(html, entry(sha256))).toEqual([article(1)]);
    expect(() => buildArticles(html, entry("0".repeat(64)))).toThrow("has changed");
  });
});
