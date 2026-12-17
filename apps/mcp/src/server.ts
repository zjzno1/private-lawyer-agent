import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { isCalendarDate } from "@pla/core/law";
import { IndexNotReadyError, lookupArticle, toArticleView, verifyQuote, type Retriever } from "@pla/core/retrieval";
import { describeError } from "@pla/db";
import { z } from "zod";

export interface LegalServerOptions {
  retriever: Retriever;
  /** 中国的当前日期，格式 "YYYY-MM-DD"，调用方没有提供日期时使用。 */
  today: () => string;
  version: string;
}

// 多个工具共用的参数。describe 的内容会发给模型，所以保留英文原文。
const AS_OF = z
  .string()
  .refine(isCalendarDate, "Use an existing day written as YYYY-MM-DD")
  .optional()
  .describe("The day whose law applies, YYYY-MM-DD. Defaults to today in China. Use the date of the contract or the event.");
const CITATION = z
  .string()
  .min(4)
  .max(60)
  .describe('One article with the law\'s name, e.g. "民法典第586条" or "合同法第一百一十四条". An article number alone is not enough.');

/** 所有工具都只读取公开的法条：不写入数据，除了本地检索之外不访问网络。 */
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

// 把结果包装成 MCP 要求的文本格式。
const reply = (value: unknown): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

/** 用调用方模型能理解并采取行动的说法报告错误；细节只留在本进程的 stderr 中。 */
function failure(err: unknown): CallToolResult {
  const text =
    err instanceof IndexNotReadyError
      ? "The statute search index is not ready. Ask the operator to run the indexing step."
      : "The statute search failed. Try again later.";
  // 查询失败的错误消息中带有检索词，所以只记录不含检索词的描述。
  console.error("[mcp] tool failed:", describeError(err));
  return { isError: true, content: [{ type: "text", text }] };
}

/**
 * 对外提供法律研究 Agent 的法条数据库：中国民事与合同法律，包含各个版本及其有效期。每个工具都返回保存的原文，
 * 绝不返回模型的转述。
 */
export function createLegalServer({ retriever, today, version }: LegalServerOptions): McpServer {
  const server = new McpServer({ name: "private-lawyer-agent", version });

  // 工具一：按关键词或问题检索条文。
  server.registerTool(
    "search_laws",
    {
      title: "Search Chinese statutes",
      description:
        "Search Chinese civil and contract law (民法典, 合同法, 担保法, 物权法 and judicial interpretations) for the articles relevant to a question. " +
        "Returns the full text of each article, the law it belongs to and whether that version was in force on as_of. " +
        "Write the query in Chinese legal terms, e.g. \"定金 数额 上限\". Use get_article when you already know the article.",
      inputSchema: {
        query: z.string().min(1).max(200).describe("Chinese keywords or a short question"),
        as_of: AS_OF,
        limit: z.number().int().min(1).max(10).default(5).describe("How many articles to return, 1 to 10"),
      },
      annotations: READ_ONLY,
    },
    async ({ query, as_of, limit }) => {
      try {
        const asOf = as_of ?? today();
        const { evidence, degraded } = await retriever.search({ query, asOf, limit });
        return reply({
          as_of: asOf,
          // 只有关键词检索：可能遗漏使用其他说法的条文。
          ...(degraded ? { warning: "Semantic search is unavailable; only keyword matches are included." } : {}),
          articles: evidence.map(toArticleView),
        });
      } catch (err) {
        return failure(err);
      }
    },
  );

  // 工具二：按编号读取一条条文。
  server.registerTool(
    "get_article",
    {
      title: "Get one statute article",
      description:
        "Return the stored text of one article, in the version that applied on as_of. A repealed law is still returned, with in_force false, " +
        "so that old contracts can be checked against the law of their time.",
      inputSchema: { citation: CITATION, as_of: AS_OF },
      annotations: READ_ONLY,
    },
    async ({ citation, as_of }) => {
      try {
        const asOf = as_of ?? today();
        const article = await lookupArticle(retriever, citation, asOf);
        return reply(article ? { as_of: asOf, found: true, article } : { as_of: asOf, found: false, note: `No stored article matches "${citation}".` });
      } catch (err) {
        return failure(err);
      }
    },
  );

  // 工具三：核对引文是否与原文一致。
  server.registerTool(
    "verify_quote",
    {
      title: "Check a quote against the statute",
      description:
        "Check whether a sentence attributed to an article appears in its stored text word for word (white space ignored). " +
        'Returns "exact", "altered" (the article exists but does not contain the sentence) or "unknown" (no such article). ' +
        "Use it before presenting any quoted statute text to a user.",
      inputSchema: {
        citation: CITATION,
        quote: z.string().min(1).max(500).describe("The sentence claimed to be in the article"),
        as_of: AS_OF,
      },
      annotations: READ_ONLY,
    },
    async ({ citation, quote, as_of }) => {
      try {
        const asOf = as_of ?? today();
        const { verdict, article } = await verifyQuote(retriever, { citation, quote, asOf });
        return reply({ as_of: asOf, verdict, ...(article ? { article: toArticleView(article) } : {}) });
      } catch (err) {
        return failure(err);
      }
    },
  );

  return server;
}
