import { sql } from "drizzle-orm";
import { check, date, integer, pgTable, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";

/**
 * Dates are calendar dates and stay "YYYY-MM-DD" strings end to end. A JS Date would add a time and a
 * time zone, which can shift an effective date by one day.
 */
const day = (name: string) => date(name, { mode: "string" });

/** The stable identity of a law. Its text lives in versions. */
export const laws = pgTable("laws", {
  id: text().primaryKey(),
  title: text().notNull(),
  shortTitle: text("short_title").notNull(),
  type: text({ enum: ["law", "judicial_interpretation"] }).notNull(),
  issuer: text().notNull(),
});

/**
 * One promulgated text of a law, in force during [effective_from, effective_to).
 * `effective_to` is the first day the text no longer applies; null means still in force.
 * The migration also adds an exclusion constraint, so two versions of a law can never overlap.
 */
export const lawVersions = pgTable(
  "law_versions",
  {
    id: text().primaryKey(),
    lawId: text("law_id")
      .notNull()
      .references(() => laws.id),
    documentNumber: text("document_number").notNull(),
    adoptedOn: day("adopted_on").notNull(),
    publishedOn: day("published_on").notNull(),
    effectiveFrom: day("effective_from").notNull(),
    effectiveTo: day("effective_to"),
    articleCount: integer("article_count").notNull(),
    sourceUrl: text("source_url").notNull(),
    sourcePublisher: text("source_publisher").notNull(),
    /** SHA-256 of the downloaded page this text was extracted from. */
    sourceSha256: text("source_sha256").notNull(),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("law_versions_period", sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`),
  ],
);

/** The unit that answers cite. `text` is the authoritative wording that citations are checked against. */
export const articles = pgTable(
  "articles",
  {
    versionId: text("version_id")
      .notNull()
      .references(() => lawVersions.id),
    number: integer().notNull(),
    /** Enclosing headings from the outside in, e.g. ["第三编 合同", "第一分编 通则", "第八章 违约责任"]. */
    path: text().array().notNull(),
    /** One line per printed paragraph, so clauses (款) and items (项) can still be told apart. */
    text: text().notNull(),
    contentHash: text("content_hash").notNull(),
    /** Derived from the version and number, so references survive a re-import. */
    id: text()
      .notNull()
      .generatedAlwaysAs(sql`version_id || ':' || number::text`),
  },
  (t) => [
    primaryKey({ columns: [t.versionId, t.number] }),
    unique("articles_id").on(t.id),
    check("articles_number_positive", sql`${t.number} > 0`),
    check("articles_text_not_empty", sql`length(${t.text}) > 0`),
  ],
);
