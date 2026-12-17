import { indexTerms, indexVersionFor, searchText, type Embedder } from "@pla/core/retrieval";
import { listUnindexed, saveArticleIndex, type Database } from "@pla/db";

// 每批处理多少条条文。
const BATCH_SIZE = 32;

/** 为缺少检索数据的条文建立索引。每一批单独保存，所以中断后可以从停下的地方继续。返回建立索引的条文数量。 */
export async function indexArticles(
  db: Database,
  embedder: Embedder,
  onProgress?: (done: number, total: number) => void,
): Promise<number> {
  const indexVersion = indexVersionFor(embedder.model);
  const pending = await listUnindexed(db, indexVersion);

  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    const batch = pending.slice(i, i + BATCH_SIZE);
    const embeddings = await embedder.embed(batch.map(searchText));
    const rows = batch.map((article, j) => {
      const embedding = embeddings[j];
      if (!embedding) throw new Error("Embedder returned fewer vectors than texts");
      const { versionId, number, contentHash } = article;
      return { versionId, number, contentHash, terms: indexTerms(article), embedding };
    });
    await saveArticleIndex(db, indexVersion, rows);
    onProgress?.(i + batch.length, pending.length);
  }
  return pending.length;
}
