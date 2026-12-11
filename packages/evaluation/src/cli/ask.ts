import { createAgent } from "@pla/core/agent";
import { loadEnv } from "@pla/core/config";
import { todayInChina } from "@pla/core/law";
import { createLLMProvider } from "@pla/core/llm";
import { createEmbedderFromEnv, createRetriever } from "@pla/core/retrieval";
import { createArticleStore, createDatabase, createPool } from "@pla/db";
import { answerToText } from "@pla/shared";

/** Runs the whole agent on one question and prints every step: pnpm agent:ask "<question>" */
const question = process.argv.slice(2).join(" ");
if (!question) throw new Error('Usage: pnpm agent:ask "<question>"');

const env = loadEnv();
const pool = createPool({ connectionString: env.DATABASE_URL });
const startedAt = Date.now();
const seconds = () => `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
try {
  const agent = createAgent({
    llm: createLLMProvider(env),
    retriever: createRetriever({ store: createArticleStore(createDatabase(pool)), embedder: createEmbedderFromEnv(env) }),
    maxRevisions: env.AGENT_MAX_RETRIES,
    maxSteps: env.AGENT_MAX_STEPS,
    maxRunMs: env.AGENT_MAX_RUN_SECONDS * 1000,
    today: todayInChina,
  });
  for await (const event of agent.run([{ role: "user", content: question }])) {
    if (event.type === "step") {
      console.log(`[${seconds()}]`, JSON.stringify(event.step));
    } else {
      const { inputTokens, outputTokens, estimatedCostUsd } = event.usage;
      const cost = estimatedCostUsd === null ? "unknown cost" : `about $${estimatedCostUsd.toFixed(4)}`;
      console.log(`[${seconds()}] tokens: ${inputTokens} in, ${outputTokens} out, ${cost}`);
      console.log(`\n${answerToText(event.answer)}`);
    }
  }
} finally {
  await pool.end();
}
