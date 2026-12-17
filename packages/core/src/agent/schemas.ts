// 模型输出的数据结构。既用来生成提示词中的 JSON Schema，也用来校验模型返回的内容。
import { z } from "zod";

/** "2019"、"2019-06" 或 "2019-06-01"，精确到用户说明的程度。 */
const StatedDate = z
  .string()
  .regex(/^\d{4}(-\d{2}(-\d{2})?)?$/)
  .nullable();

// 第一步的三种结果：research 检索、reply 直接回复、clarify 追问。
const research = z.object({
  route: z.literal("research"),
  /** 用户最新的问题，改写成不依赖上文也能看懂的完整问题。 */
  question: z.string().min(1).max(1_000),
  // 最多六条：问题的几个角度，加上问题中每个法律概念各一条。
  queries: z.array(z.string().min(1).max(100)).min(1).max(6),
  contractDate: StatedDate,
  eventDate: StatedDate,
});
const reply = z.object({ route: z.literal("reply"), text: z.string().min(1).max(500) });
const clarify = z.object({ route: z.literal("clarify"), questions: z.array(z.string().min(1).max(200)).min(1).max(3) });

// 用 route 字段区分类型，TypeScript 能据此自动收窄类型。
export const UnderstandingSchema = z.discriminatedUnion("route", [research, clarify, reply]);
/** 刚追问过之后使用，避免连续两次追问用户。 */
export const UnderstandingWithoutClarifySchema = z.discriminatedUnion("route", [research, reply]);
export type Understanding = z.infer<typeof UnderstandingSchema>;
export type ResearchPlan = z.infer<typeof research>;

/** 模型有时会写成 "[E1]" 或 "e1"，这里统一成 "E1"。 */
const Ref = z.string().transform((ref) => ref.replace(/\W/g, "").toUpperCase());

/** 回答草稿的结构。 */
const answer = z.object({
  action: z.literal("answer"),
  // 要点放在最前面，这样模型先写推理过程，再写以此为依据的结论。
  points: z
    .array(
      z.object({
        text: z.string().min(1).max(800),
        citations: z.array(z.object({ ref: Ref, quote: z.string() })).min(1).max(5),
      }),
    )
    .max(8),
  conclusion: z.string().min(1).max(800),
  suggestions: z.array(z.string().min(1).max(300)).max(5),
  caveats: z.array(z.string().min(1).max(300)).max(5),
});
/** 模型要求再次检索时的输出。 */
const search = z.object({ action: z.literal("search"), queries: z.array(z.string().min(1).max(100)).min(1).max(3) });

// 还能检索时，模型在“检索”和“回答”之间二选一；不能再检索时，只能回答。
export const DraftSchema = z.discriminatedUnion("action", [search, answer]);
export const FinalDraftSchema = answer;
export type Draft = z.infer<typeof answer>;
