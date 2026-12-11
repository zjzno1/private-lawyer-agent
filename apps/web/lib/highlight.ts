/**
 * Splits a text around a quote: [before, quote, after]. White space is ignored when matching, because a
 * quote may run across a paragraph break. Returns undefined if the quote does not occur.
 */
export function splitAtQuote(text: string, quote: string): [string, string, string] | undefined {
  const positions: number[] = [];
  let compact = "";
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i]!)) continue;
    positions.push(i);
    compact += text[i];
  }
  const needle = quote.replace(/\s/g, "");
  const at = needle ? compact.indexOf(needle) : -1;
  if (at < 0) return undefined;
  const start = positions[at]!;
  const end = positions[at + needle.length - 1]! + 1;
  return [text.slice(0, start), text.slice(start, end), text.slice(end)];
}
