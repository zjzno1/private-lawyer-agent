import { describe, expect, it } from "vitest";
import { z } from "zod";
import { FakeProvider, structuredOutput } from "../src/llm/index";

const Schema = z.object({ intent: z.enum(["consult", "other"]), amount: z.number().nullable() });
const ask = { messages: [{ role: "system" as const, content: "分类" }, { role: "user" as const, content: "定金 2 万" }] };
const VALID = '{"intent":"consult","amount":20000}';

describe("structuredOutput", () => {
  it("returns validated data and puts the schema into the system prompt", async () => {
    const llm = new FakeProvider([VALID]);
    const { data } = await structuredOutput(llm, ask, Schema);
    expect(data).toEqual({ intent: "consult", amount: 20000 });
    expect(llm.requests[0]?.json).toBe(true);
    expect(llm.requests[0]?.messages).toHaveLength(2);
    expect(llm.requests[0]?.messages[0]?.content).toMatch(/^分类[\s\S]*JSON Schema[\s\S]*"intent"/);
  });

  it("accepts JSON wrapped in a Markdown fence", async () => {
    const { data } = await structuredOutput(new FakeProvider([`\`\`\`json\n${VALID}\n\`\`\``]), ask, Schema);
    expect(data.amount).toBe(20000);
  });

  it("feeds the validation error back once and sums usage", async () => {
    const bad = '{"intent":"consult","amount":"两万"}';
    const llm = new FakeProvider([bad, VALID]);
    const { data, usage } = await structuredOutput(llm, ask, Schema);
    expect(data.amount).toBe(20000);
    expect(usage).toMatchObject({ attempts: 2, inputTokens: 20, outputTokens: bad.length + VALID.length });
    const repair = llm.requests[1]?.messages ?? [];
    expect(repair.at(-2)).toEqual({ role: "assistant", content: bad });
    expect(repair.at(-1)?.content).toContain("amount");
  });

  it("recovers from a blank reply without sending an empty assistant turn", async () => {
    const llm = new FakeProvider(["   ", VALID]);
    await structuredOutput(llm, ask, Schema);
    expect(llm.requests[1]?.messages.map((m) => m.role)).toEqual(["system", "user", "user"]);
  });

  it("throws schema_violation when the repair fails too", async () => {
    const llm = new FakeProvider(["not json", "{}"]);
    await expect(structuredOutput(llm, ask, Schema)).rejects.toMatchObject({ code: "schema_violation" });
    expect(llm.requests).toHaveLength(2);
  });

  it("does not try to repair truncated output", async () => {
    const llm = new FakeProvider([{ text: '{"intent":', finishReason: "length" }, VALID]);
    await expect(structuredOutput(llm, ask, Schema)).rejects.toMatchObject({ code: "output_truncated" });
    expect(llm.requests).toHaveLength(1);
  });

  it("asks once more when reasoning may have used up the limit, and counts both calls", async () => {
    const cut = { text: '{"intent":', finishReason: "length" as const };
    const llm = new FakeProvider([cut, VALID]);
    const { data, usage } = await structuredOutput(llm, { ...ask, thinking: "low" }, Schema);
    expect(data.amount).toBe(20000);
    expect(usage.attempts).toBe(2);
    expect(llm.requests[1]).toEqual(llm.requests[0]);

    const stuck = new FakeProvider([cut, cut, VALID]);
    await expect(structuredOutput(stuck, { ...ask, thinking: "low" }, Schema)).rejects.toMatchObject({ code: "output_truncated" });
    expect(stuck.requests).toHaveLength(2);
  });

  it("still allows a repair after such a restart", async () => {
    const llm = new FakeProvider([{ text: "", finishReason: "length" }, "{}", VALID]);
    await expect(structuredOutput(llm, { ...ask, thinking: "low" }, Schema)).resolves.toBeDefined();
  });
});
