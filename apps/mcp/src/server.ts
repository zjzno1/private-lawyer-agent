import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { isCalendarDate } from "@pla/core/law";
import { IndexNotReadyError, lookupArticle, toArticleView, verifyQuote, type Retriever } from "@pla/core/retrieval";
import { describeError } from "@pla/db";
import { z } from "zod";

export interface LegalServerOptions {
  retriever: Retriever;
  /** Current date in China as "YYYY-MM-DD", used when the caller gives no date. */
  today: () => string;
  version: string;
}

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

/** Every tool only reads public statute text: no writes, no network calls beyond the local search. */
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const reply = (value: unknown): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

/** Errors are told to the calling model in words it can act on; details stay in this process's stderr. */
function failure(err: unknown): CallToolResult {
  const text =
    err instanceof IndexNotReadyError
      ? "The statute search index is not ready. Ask the operator to run the indexing step."
      : "The statute search failed. Try again later.";
  // A failed query carries the search words in its message, so only a description without them is logged.
  console.error("[mcp] tool failed:", describeError(err));
  return { isError: true, content: [{ type: "text", text }] };
}

/**
 * Exposes the statute database of the legal research agent: Chinese civil and contract law, every
 * version with the dates it was in force. Each tool returns the stored text, never a model's paraphrase.
 */
export function createLegalServer({ retriever, today, version }: LegalServerOptions): McpServer {
  const server = new McpServer({ name: "private-lawyer-agent", version });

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
          // Keyword search only: results may miss articles that use other words.
          ...(degraded ? { warning: "Semantic search is unavailable; only keyword matches are included." } : {}),
          articles: evidence.map(toArticleView),
        });
      } catch (err) {
        return failure(err);
      }
    },
  );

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
