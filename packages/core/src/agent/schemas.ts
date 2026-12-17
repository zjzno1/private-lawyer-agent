import { z } from "zod";

/** "2019", "2019-06" or "2019-06-01", as precise as the user stated it. */
const StatedDate = z
  .string()
  .regex(/^\d{4}(-\d{2}(-\d{2})?)?$/)
  .nullable();

const research = z.object({
  route: z.literal("research"),
  /** The user's latest question as a self-contained question. */
  question: z.string().min(1).max(1_000),
  // Up to six: the angles of the question plus one per legal term it names.
  queries: z.array(z.string().min(1).max(100)).min(1).max(6),
  contractDate: StatedDate,
  eventDate: StatedDate,
});
const reply = z.object({ route: z.literal("reply"), text: z.string().min(1).max(500) });
const clarify = z.object({ route: z.literal("clarify"), questions: z.array(z.string().min(1).max(200)).min(1).max(3) });

export const UnderstandingSchema = z.discriminatedUnion("route", [research, clarify, reply]);
/** Used right after a clarification, so that the user is never asked twice in a row. */
export const UnderstandingWithoutClarifySchema = z.discriminatedUnion("route", [research, reply]);
export type Understanding = z.infer<typeof UnderstandingSchema>;
export type ResearchPlan = z.infer<typeof research>;

/** Models also write "[E1]" or "e1". */
const Ref = z.string().transform((ref) => ref.replace(/\W/g, "").toUpperCase());

const answer = z.object({
  action: z.literal("answer"),
  // The points come first so that the conclusion is written after the reasoning it rests on.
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
const search = z.object({ action: z.literal("search"), queries: z.array(z.string().min(1).max(100)).min(1).max(3) });

export const DraftSchema = z.discriminatedUnion("action", [search, answer]);
export const FinalDraftSchema = answer;
export type Draft = z.infer<typeof answer>;
