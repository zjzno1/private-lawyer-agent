import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ArticleRecordSchema, CorrectionsSchema, ManifestSchema, type ArticleRecord, type Corrections, type Source } from "./manifest";

const DATA_DIR = new URL("../../../data/", import.meta.url);

export const dataPath = (relative: string) => fileURLToPath(new URL(relative, DATA_DIR));
export const articlesPath = (versionId: string) => dataPath(`laws/${versionId}.jsonl`);

export async function readManifest(): Promise<Source[]> {
  return ManifestSchema.parse(JSON.parse(await readFile(dataPath("sources.json"), "utf8")));
}

export async function readCorrections(versionId: string): Promise<Corrections | undefined> {
  const path = dataPath(`corrections/${versionId}.json`);
  if (!existsSync(path)) return undefined;
  return CorrectionsSchema.parse(JSON.parse(await readFile(path, "utf8")));
}

export async function readArticles(versionId: string): Promise<ArticleRecord[]> {
  const lines = (await readFile(articlesPath(versionId), "utf8")).split("\n").filter(Boolean);
  return lines.map((line, i) => {
    const parsed = ArticleRecordSchema.safeParse(JSON.parse(line));
    if (!parsed.success) throw new Error(`${versionId}.jsonl line ${i + 1}: ${parsed.error.issues[0]?.message}`);
    return parsed.data;
  });
}
