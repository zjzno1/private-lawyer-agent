import { load } from "cheerio";

/** 解析后的页面节点（即 domhandler 的 AnyNode，cheerio 没有重新导出它）。 */
type DomNode = Exclude<Parameters<typeof load>[0], string | Buffer | unknown[]>;

/** 使用私有区字符，它不可能出现在正文中，HTML 解析器也会保留它（NUL 会被丢弃）。 */
const LINE_BREAK = "";

/** 会另起一段的元素。其他元素（span、链接、加粗）都属于当前行。 */
const BLOCK = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ul", "ol", "table", "tr", "td", "th", "section", "article", "blockquote"]);

/**
 * 返回已保存网页中的各个段落，每段一个字符串，不含空段落。不同网页把正文放在 <p> 中、标题中（有的标题包住整章），
 * 或者直接放在容器中用 <br> 分行；这里一律按文档顺序读取。
 */
export function extractParagraphs(html: string, selector: string): string[] {
  const $ = load(html);
  const root = $(selector);
  if (root.length !== 1) throw new Error(`Selector "${selector}" matched ${root.length} elements, expected 1`);
  root.find("script, style").remove();

  const lines: string[] = [];
  let current = "";
  // 结束当前段落，把累积的文字按换行符拆开保存。
  const flush = () => {
    lines.push(...current.split(LINE_BREAK));
    current = "";
  };
  // 深度优先遍历节点。
  const walk = (node: DomNode) => {
    if (node.type === "text") {
      // HTML 源码中的换行没有意义；只有 <br> 和块级元素的边界才会分行。
      current += node.data;
    } else if (node.type === "tag") {
      if (node.name === "br") {
        current += LINE_BREAK;
        return;
      }
      // 块级元素的前后都要断开。
      const block = BLOCK.has(node.name);
      if (block) flush();
      node.children.forEach(walk);
      if (block) flush();
    }
  };
  root.contents().each((_, node) => walk(node));
  flush();
  return lines.map(normalizeLine).filter((line) => line !== "");
}

const FULL_WIDTH: Record<string, string> = { "(": "（", ")": "）", ";": "；", ":": "：", ",": "，" };

/**
 * 只调整排版，绝不改动文字：去掉排版用的空格，并把各网页用法不一的半角标点换成全角。不使用 Unicode NFKC，
 * 因为它的效果正好相反。
 */
export function normalizeLine(line: string): string {
  return line
    // \s 也包括这些网页中出现的不换行空格、全身空格和全角空格。
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[();:,]/g, (c) => FULL_WIDTH[c] ?? c);
}
