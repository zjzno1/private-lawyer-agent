import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseEnv } from "../src/config/index";
import { createLLMProvider, structuredOutput } from "../src/llm/index";

/** Calls the real endpoint and costs money, so it only runs with LIVE_TEST=1. */
describe.runIf(process.env.LIVE_TEST === "1")("live LLM endpoint", () => {
  const llm = () => createLLMProvider(parseEnv(process.env));

  it("streams an answer with usage", { timeout: 60_000 }, async () => {
    const types = new Set<string>();
    let inputTokens = 0;
    for await (const c of llm().stream({ messages: [{ role: "user", content: "用一句话解释什么是定金。" }] })) {
      types.add(c.type);
      if (c.type === "done") inputTokens = c.usage.inputTokens;
    }
    expect([...types]).toEqual(["text", "done"]);
    expect(inputTokens).toBeGreaterThan(0);
  });

  it("returns structured output", { timeout: 60_000 }, async () => {
    const { data } = await structuredOutput(
      llm(),
      { messages: [{ role: "user", content: "我付了 2 万元定金，对方违约了。提取定金金额（元）。" }] },
      z.object({ depositYuan: z.number() }),
    );
    expect(data.depositYuan).toBe(20_000);
  });
});
