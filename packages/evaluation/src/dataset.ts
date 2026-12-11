import { readFile } from "node:fs/promises";
import { z } from "zod";

export const RetrievalCaseSchema = z.object({
  id: z.string().min(1),
  /** Tune on "dev" only; "test" is for reporting. */
  split: z.enum(["dev", "test"]),
  kind: z.enum(["exact", "keyword", "colloquial", "time"]),
  query: z.string().min(1),
  asOf: z.iso.date(),
  /** Articles an answer cannot do without. Other relevant articles may exist. */
  expected: z.array(z.string().regex(/^[a-z0-9-]+:\d+$/)).min(1),
});
export type RetrievalCase = z.infer<typeof RetrievalCaseSchema>;

export async function readRetrievalCases(): Promise<RetrievalCase[]> {
  const file = new URL("../../../data/evaluation/retrieval.jsonl", import.meta.url);
  const lines = (await readFile(file, "utf8")).split("\n").filter(Boolean);
  return lines.map((line) => RetrievalCaseSchema.parse(JSON.parse(line)));
}
