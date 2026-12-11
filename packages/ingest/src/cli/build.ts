import { readFile, writeFile } from "node:fs/promises";
import { buildArticles } from "../build";
import { articlesPath, dataPath, readCorrections, readManifest } from "../data-dir";

/** data/raw/*.html -> data/laws/*.jsonl. Only needed when a source or the parser changes. */
for (const entry of await readManifest()) {
  const { id } = entry.version;
  const corrections = await readCorrections(id);
  const articles = buildArticles(await readFile(dataPath(`raw/${entry.source.file}`)), entry, corrections);
  await writeFile(articlesPath(id), articles.map((a) => `${JSON.stringify(a)}\n`).join(""));
  console.log(`[data] ${id}: ${articles.length} articles, ${corrections?.articles.length ?? 0} corrected`);
}
