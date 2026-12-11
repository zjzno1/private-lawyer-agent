import { load } from "cheerio";

/** Private-use character, so it cannot occur in the text and the HTML parser keeps it (it drops NUL). */
const LINE_BREAK = "\uE000";

/** Returns the printed paragraphs of a saved page, one string each, without blank ones. */
export function extractParagraphs(html: string, selector: string): string[] {
  const $ = load(html);
  const root = $(selector);
  if (root.length !== 1) throw new Error(`Selector "${selector}" matched ${root.length} elements, expected 1`);

  root.find("script, style").remove();
  const lines: string[] = [];
  root.find("p").each((_, element) => {
    const p = $(element);
    // Line breaks in the HTML source mean nothing; only <br> separates printed lines.
    p.find("br").replaceWith(LINE_BREAK);
    lines.push(...p.text().split(LINE_BREAK));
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
