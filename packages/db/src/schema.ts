import type { Answer, Step } from "@pla/shared";
import { sql } from "drizzle-orm";
import {
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  vector,
} from "drizzle-orm/pg-core";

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
  /** Other names people use when citing the law, e.g. "合同编通则解释". */
  aliases: text().array().notNull().default([]),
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

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/**
 * Search data derived from `articles`; it can be dropped and rebuilt at any time.
 * There is deliberately no HNSW index: an exact scan over a few thousand rows takes milliseconds and
 * finds every match, while an approximate index would filter by date only after picking its neighbours.
 */
export const articleIndex = pgTable(
  "article_index",
  {
    versionId: text("version_id").notNull(),
    number: integer().notNull(),
    /** Embedding model, dictionary and text layout used. Rows built differently must not be compared. */
    indexVersion: text("index_version").notNull(),
    /** `articles.content_hash` at indexing time; a difference means the row is stale. */
    contentHash: text("content_hash").notNull(),
    terms: tsvector().notNull(),
    termCount: integer("term_count").notNull(),
    embedding: vector({ dimensions: 1024 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.versionId, t.number] }),
    foreignKey({ columns: [t.versionId, t.number], foreignColumns: [articles.versionId, articles.number] }).onDelete(
      "cascade",
    ),
  ],
);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** SHA-256 of the visitor token. The token itself is never stored, so a leaked table opens nothing. */
    ownerHash: text("owner_hash").notNull(),
    title: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Time of the last question; decides the order of the list and when the conversation expires. */
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("conversations_owner").on(t.ownerHash, t.updatedAt.desc()), index("conversations_updated").on(t.updatedAt)],
);

/**
 * One question with its answer. Keeping both in one row means that an answer can never end up next to
 * another question, even if two tabs ask at the same time.
 */
export const conversationTurns = pgTable(
  "conversation_turns",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    position: integer().notNull(),
    question: text().notNull(),
    /** A full copy including the cited articles, so it still shows what the user saw after the laws are re-imported. */
    answer: jsonb().$type<Answer>(),
    steps: jsonb().$type<Step[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.conversationId, t.position] })],
);

/** Requests counted per key and fixed time window, e.g. one row per IP address and hour. */
export const rateLimitCounters = pgTable(
  "rate_limit_counters",
  {
    key: text().notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] }), index("rate_limit_counters_window").on(t.windowStart)],
);
