import { z } from "zod";

const DateString = z.iso.date();

/** data/sources.json 中的一项：是什么法律、何时适用、来自哪里。 */
export const SourceSchema = z.object({
  law: z.object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    title: z.string().min(1),
    shortTitle: z.string().min(1),
    /** 人们引用这部法律时的其他叫法。 */
    aliases: z.array(z.string().min(1)),
    type: z.enum(["law", "judicial_interpretation"]),
    issuer: z.string().min(1),
  }),
  version: z.object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    documentNumber: z.string().min(1),
    adoptedOn: DateString,
    publishedOn: DateString,
    effectiveFrom: DateString,
    /** 不再适用的第一天；仍然有效时为 null。 */
    effectiveTo: DateString.nullable(),
    articleCount: z.number().int().positive(),
  }),
  source: z.object({
    url: z.url(),
    publisher: z.string().min(1),
    retrievedOn: DateString,
    /** data/raw/ 中的文件名。 */
    file: z.string().min(1),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    /** 存放法律正文的元素；网页中可能还有一份隐藏的副本。 */
    selector: z.string().min(1),
    /** 以此开头的行表示正文结束（同一元素中可能还有链接或署名）。 */
    endMarker: z.string().min(1).optional(),
    /** 正文不分编或章，所以条文的标题路径为空。 */
    noHeadings: z.literal(true).optional(),
  }),
});
export type Source = z.infer<typeof SourceSchema>;

/** 完整的来源清单，版本 id 不能重复。 */
export const ManifestSchema = z.array(SourceSchema).refine(
  (all) => new Set(all.map((s) => s.version.id)).size === all.length,
  "Version ids must be unique",
);

/** data/laws/<版本 id>.jsonl 中的一行。 */
export const ArticleRecordSchema = z.object({
  number: z.number().int().positive(),
  /** 标题路径，从最外层开始；只有不分编章的法律才为空（由 findProblems 检查）。 */
  path: z.array(z.string().min(1)),
  text: z.string().min(1),
});
export type ArticleRecord = z.infer<typeof ArticleRecordSchema>;

/** data/corrections/<版本 id>.json：修正下载网页中的录入错误。 */
export const CorrectionsSchema = z.object({
  reason: z.string().min(1),
  consulted: z.array(z.string().min(1)).min(1),
  articles: z.array(z.object({ number: z.number().int().positive(), from: z.string().min(1), to: z.string().min(1) })),
});
export type Corrections = z.infer<typeof CorrectionsSchema>;
