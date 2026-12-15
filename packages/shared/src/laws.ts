import { z } from "zod";
import { SourceSchema } from "./answer";
import { isCalendarDate } from "./date";

export const LAW_SEARCH_LIMITS = { maxQueryChars: 100, results: 10 } as const;

export const LawSearchQuerySchema = z.object({
  q: z.string().trim().min(1, "请输入关键词或条文").max(LAW_SEARCH_LIMITS.maxQueryChars),
  /** The day whose law applies; today in China when missing. */
  asOf: z.string().refine(isCalendarDate, "日期格式应为 YYYY-MM-DD，且是真实存在的日期").optional(),
});
export type LawSearchQuery = z.infer<typeof LawSearchQuerySchema>;

export const LawArticleSchema = SourceSchema.extend({
  /** Whether this version applied on the day searched. A named article of a repealed law is still returned. */
  inForce: z.boolean(),
  /** The query named this article, e.g. "民法典第586条". */
  cited: z.boolean(),
});
export type LawArticle = z.infer<typeof LawArticleSchema>;

export const LawSearchResultSchema = z.object({
  asOf: z.string(),
  /** Only keyword matches: the semantic search was unavailable. */
  degraded: z.boolean(),
  articles: z.array(LawArticleSchema),
});
export type LawSearchResult = z.infer<typeof LawSearchResultSchema>;
