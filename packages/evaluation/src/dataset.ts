import { readFile } from "node:fs/promises";
import { z } from "zod";

/** 一条检索评测用例：问题，以及应该检索到的条文。 */
export const RetrievalCaseSchema = z.object({
  id: z.string().min(1),
  /** 只能在 "dev" 上调优；"test" 用于报告结果。 */
  split: z.enum(["dev", "test"]),
  kind: z.enum(["exact", "keyword", "colloquial", "time"]),
  query: z.string().min(1),
  asOf: z.iso.date(),
  /** 回答必不可少的条文。可能还有其他相关的条文。 */
  expected: z.array(z.string().regex(/^[a-z0-9-]+:\d+$/)).min(1),
});
export type RetrievalCase = z.infer<typeof RetrievalCaseSchema>;

/** 读取并校验全部检索评测用例。 */
export async function readRetrievalCases(): Promise<RetrievalCase[]> {
  const file = new URL("../../../data/evaluation/retrieval.jsonl", import.meta.url);
  const lines = (await readFile(file, "utf8")).split("\n").filter(Boolean);
  return lines.map((line) => RetrievalCaseSchema.parse(JSON.parse(line)));
}
