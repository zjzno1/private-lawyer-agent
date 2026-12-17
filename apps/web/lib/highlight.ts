/** 以引文为界拆分文本：[之前, 引文, 之后]。匹配时忽略空白，因为引文可能跨越段落。找不到引文时返回 undefined。 */
export function splitAtQuote(text: string, quote: string): [string, string, string] | undefined {
  // 去掉空白后再查找，同时记录每个字符在原文中的位置，找到后就能换算回原文的位置。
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
