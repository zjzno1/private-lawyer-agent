import { z } from "zod";

const DateString = z.iso.date();

/** One entry of data/sources.json: what the text is, when it applies, and where it came from. */
export const SourceSchema = z.object({
  law: z.object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    title: z.string().min(1),
    shortTitle: z.string().min(1),
    /** Other names people use when citing the law. */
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
    /** First day the text no longer applies; null while in force. */
    effectiveTo: DateString.nullable(),
    articleCount: z.number().int().positive(),
  }),
  source: z.object({
    url: z.url(),
    publisher: z.string().min(1),
    retrievedOn: DateString,
    /** File name inside data/raw/. */
    file: z.string().min(1),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    /** Element that holds the statute text; pages may contain a second, hidden copy. */
    selector: z.string().min(1),
    /** A line starting with this ends the text (links or credits inside the same element). */
    endMarker: z.string().min(1).optional(),
    /** The text is not divided into parts or chapters, so its articles have an empty heading path. */
    noHeadings: z.literal(true).optional(),
  }),
});
export type Source = z.infer<typeof SourceSchema>;

export const ManifestSchema = z.array(SourceSchema).refine(
  (all) => new Set(all.map((s) => s.version.id)).size === all.length,
  "Version ids must be unique",
);

/** One line of data/laws/<version id>.jsonl. */
export const ArticleRecordSchema = z.object({
  number: z.number().int().positive(),
  /** Headings from the outermost; empty only for texts without parts or chapters (checked by findProblems). */
  path: z.array(z.string().min(1)),
  text: z.string().min(1),
});
export type ArticleRecord = z.infer<typeof ArticleRecordSchema>;

/** data/corrections/<version id>.json: fixes for transcription errors in the downloaded page. */
export const CorrectionsSchema = z.object({
  reason: z.string().min(1),
  consulted: z.array(z.string().min(1)).min(1),
  articles: z.array(z.object({ number: z.number().int().positive(), from: z.string().min(1), to: z.string().min(1) })),
});
export type Corrections = z.infer<typeof CorrectionsSchema>;
