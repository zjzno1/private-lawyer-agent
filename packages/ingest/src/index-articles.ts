import { indexTerms, indexVersionFor, searchText, type Embedder } from "@pla/core/retrieval";
import { listUnindexed, saveArticleIndex, type Database } from "@pla/db";

const BATCH_SIZE = 32;

/**
 * Builds search data for every article that lacks it. Each batch is saved on its own, so an
 * interrupted run continues where it stopped. Returns the number of articles indexed.
 */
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
