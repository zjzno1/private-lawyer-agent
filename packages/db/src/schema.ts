// 数据库表结构（Drizzle）。laws → law_versions → articles 是法律数据，article_index 是检索索引，其余是对话、
// 限流、运行记录和账号。
import type { Answer, NodeSpan, RunOutcome, Step } from "@pla/shared";
import { sql } from "drizzle-orm";
import {
  check,
  customType,
  date,
  doublePrecision,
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

/** 这里的日期都是日历日期，全程保持 "YYYY-MM-DD" 字符串。JS 的 Date 会附带时间和时区，可能让生效日期偏差一天。 */
const day = (name: string) => date(name, { mode: "string" });

/** 一部法律的固定身份信息。正文存放在各个版本中。 */
export const laws = pgTable("laws", {
  id: text().primaryKey(),
  title: text().notNull(),
  shortTitle: text("short_title").notNull(),
  /** 人们引用这部法律时的其他叫法，例如“合同编通则解释”。 */
  aliases: text().array().notNull().default([]),
  type: text({ enum: ["law", "judicial_interpretation"] }).notNull(),
  issuer: text().notNull(),
});

/**
 * 一部法律公布的一个版本，在 [effective_from, effective_to) 期间有效。`effective_to` 是不再适用的第一天；null
 * 表示仍然有效。迁移文件还添加了排他约束，所以同一部法律的两个版本不会重叠。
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
    /** 提取正文所用的下载页面的 SHA-256。 */
    sourceSha256: text("source_sha256").notNull(),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("law_versions_period", sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} > ${t.effectiveFrom}`),
  ],
);

/** 回答引用的基本单位。`text` 是权威原文，引文都与它核对。 */
export const articles = pgTable(
  "articles",
  {
    versionId: text("version_id")
      .notNull()
      .references(() => lawVersions.id),
    number: integer().notNull(),
    /** 所属的各级标题，从外到内，例如 ["第三编 合同", "第一分编 通则", "第八章 违约责任"]。 */
    path: text().array().notNull(),
    /** 原文的每一段占一行，这样仍能区分“款”和“项”。 */
    text: text().notNull(),
    contentHash: text("content_hash").notNull(),
    /** 由版本和编号生成，所以重新导入后，原有的引用依然有效。 */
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

/** Drizzle 没有内置 tsvector 类型，这里自定义。 */
const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/**
 * 由 `articles` 生成的检索数据，随时可以删除重建。有意不建 HNSW 索引：精确扫描几千行只需几毫秒，而且不会遗漏；
 * 近似索引则是先选出近邻，再按日期过滤。
 */
export const articleIndex = pgTable(
  "article_index",
  {
    versionId: text("version_id").notNull(),
    number: integer().notNull(),
    /** 所用的向量模型、词典和文本处理方式。用不同方式建立的数据不能互相比较。 */
    indexVersion: text("index_version").notNull(),
    /** 建立索引时的 `articles.content_hash`；不一致说明这一行已经过期。 */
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

/** 对话。 */
export const conversations = pgTable(
  "conversations",
  {
    id: uuid().primaryKey().defaultRandom(),
    /**
     * 对话的归属者：账号为 `user:<id>`，否则为访客令牌的 SHA-256。令牌本身从不保存，所以即使表泄露，
     * 也无法用来访问。
     */
    ownerHash: text("owner_hash").notNull(),
    title: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** 最后一次提问的时间；决定列表的顺序，以及对话何时过期。 */
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("conversations_owner").on(t.ownerHash, t.updatedAt.desc()), index("conversations_updated").on(t.updatedAt)],
);

/** 一个问题和它的回答。两者放在同一行，即使两个标签页同时提问，回答也不会配错问题。 */
export const conversationTurns = pgTable(
  "conversation_turns",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    position: integer().notNull(),
    question: text().notNull(),
    /** 完整的副本，包含引用的条文，所以重新导入法律之后，仍能显示用户当时看到的内容。 */
    answer: jsonb().$type<Answer>(),
    steps: jsonb().$type<Step[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.conversationId, t.position] })],
);

/** 按键和固定时间窗口统计的请求数，例如每个 IP 地址每小时一行。 */
export const rateLimitCounters = pgTable(
  "rate_limit_counters",
  {
    key: text().notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] }), index("rate_limit_counters_window").on(t.windowStart)],
);

/** 每次 Agent 运行一行：费用、耗时和结果。不含问题、回答或检索语句，所以可以比所属的对话保留更久。 */
export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid().primaryKey().defaultRandom(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** 对话还存在时，可以由此查到对应的运行。 */
    conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    agentVersion: text("agent_version").notNull(),
    outcome: text().$type<RunOutcome>().notNull(),
    errorCode: text("error_code"),
    latencyMs: integer("latency_ms").notNull(),
    llmCalls: integer("llm_calls").notNull(),
    attempts: integer().notNull(),
    inputTokens: integer("input_tokens").notNull(),
    cachedInputTokens: integer("cached_input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    reasoningTokens: integer("reasoning_tokens").notNull(),
    /** 按本地价格表估算；模型没有价格时为 null。 */
    costUsd: doublePrecision("cost_usd"),
    spans: jsonb().$type<NodeSpan[]>().notNull(),
  },
  (t) => [index("agent_runs_created").on(t.createdAt)],
);

/** 账号。 */
export const users = pgTable("users", {
  id: uuid().primaryKey().defaultRandom(),
  /** 小写形式，见 UsernameSchema。 */
  username: text().notNull().unique(),
  /** scrypt 哈希及其参数，例如 `scrypt$15$8$1$<salt>$<hash>`，以后可以提高计算成本。 */
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * 已登录的浏览器。cookie 中是随机令牌，这里只保存它的 SHA-256，所以即使表泄露，也不能用来登录。
 * 删除一行就能立即让对应的浏览器退出登录，这是签名令牌（JWT）做不到的。
 */
export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** 使用期间会不断延后；见 API 中的会话有效期。 */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("sessions_user").on(t.userId), index("sessions_expires").on(t.expiresAt)],
);
