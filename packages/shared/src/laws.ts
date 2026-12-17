import { z } from "zod";
import { SourceSchema } from "./answer";
import { isCalendarDate } from "./date";

// 条文检索页面的限制：关键词长度和返回数量。
export const LAW_SEARCH_LIMITS = { maxQueryChars: 100, results: 10 } as const;

export const LawSearchQuerySchema = z.object({
  q: z.string().trim().min(1, "请输入关键词或条文").max(LAW_SEARCH_LIMITS.maxQueryChars),
  /** 按哪一天的法律检索；省略时为中国的今天。 */
  asOf: z.string().refine(isCalendarDate, "日期格式应为 YYYY-MM-DD，且是真实存在的日期").optional(),
});
export type LawSearchQuery = z.infer<typeof LawSearchQuerySchema>;

/** 检索到的一条条文，在 SourceSchema 的基础上增加两个字段。 */
export const LawArticleSchema = SourceSchema.extend({
  /** 这个版本在检索日期是否有效。用户点名的条文即使已经废止也会返回。 */
  inForce: z.boolean(),
  /** 检索语句点名了这一条，例如“民法典第586条”。 */
  cited: z.boolean(),
});
export type LawArticle = z.infer<typeof LawArticleSchema>;

export const LawSearchResultSchema = z.object({
  asOf: z.string(),
  /** 只有关键词检索的结果：语义检索不可用。 */
  degraded: z.boolean(),
  articles: z.array(LawArticleSchema),
});
export type LawSearchResult = z.infer<typeof LawSearchResultSchema>;
