import { load } from "cheerio";

/** Private-use character, so it cannot occur in the text and the HTML parser keeps it (it drops NUL). */
const LINE_BREAK = "\uE000";

/** Returns the printed paragraphs of a saved page, one string each, without blank ones. */
export function extractParagraphs(html: string, selector: string): string[] {
  const $ = load(html);
  const root = $(selector);
  if (root.length !== 1) throw new Error(`Selector "${selector}" matched ${root.length} elements, expected 1`);

  root.find("script, style").remove();
  // Line breaks in the HTML source mean nothing; only <br> separates printed lines.
  root.find("br").replaceWith(LINE_BREAK);
  const lines: string[] = [];
  // Some pages print chapter titles as <h2> rather than <p>. Elements come back in document order.
  root.find("p, h1, h2, h3, h4, h5, h6").each((_, element) => {
    const block = $(element);
    // A heading may wrap the paragraphs of its chapter; those are read as paragraphs of their own.
    const own = /^h\d$/.test(element.tagName) ? block.clone().children("p").remove().end() : block;
    lines.push(...own.text().split(LINE_BREAK));
  });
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
