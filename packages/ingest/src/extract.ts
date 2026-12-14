import { load } from "cheerio";

/** A node of the parsed page (domhandler's AnyNode, which cheerio does not re-export). */
type DomNode = Exclude<Parameters<typeof load>[0], string | Buffer | unknown[]>;

/** Private-use character, so it cannot occur in the text and the HTML parser keeps it (it drops NUL). */
const LINE_BREAK = "";

/** Elements that start a new printed paragraph. Anything else (spans, links, bold) is part of the line. */
const BLOCK = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "ul", "ol", "table", "tr", "td", "th", "section", "article", "blockquote"]);

/**
 * Returns the printed paragraphs of a saved page, one string each, without blank ones. Pages put the text
 * in <p>, in headings (some wrapping a whole chapter), or straight into the container with <br> between
 * lines; all are read in document order.
 */
export function extractParagraphs(html: string, selector: string): string[] {
  const $ = load(html);
  const root = $(selector);
  if (root.length !== 1) throw new Error(`Selector "${selector}" matched ${root.length} elements, expected 1`);
  root.find("script, style").remove();

  const lines: string[] = [];
  let current = "";
  const flush = () => {
    lines.push(...current.split(LINE_BREAK));
    current = "";
  };
  const walk = (node: DomNode) => {
    if (node.type === "text") {
      // Line breaks in the HTML source mean nothing; only <br> and block boundaries separate printed lines.
      current += node.data;
    } else if (node.type === "tag") {
      if (node.name === "br") {
        current += LINE_BREAK;
        return;
      }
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
 * Changes typography only, never words: removes layout spaces and replaces half-width punctuation that
 * the web pages use inconsistently. Unicode NFKC is avoided because it does the opposite.
 */
export function normalizeLine(line: string): string {
  return line
    // \s also covers the no-break, em and ideographic spaces found in these pages.
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[();:,]/g, (c) => FULL_WIDTH[c] ?? c);
}
