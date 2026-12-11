import { z } from "zod";
import { LLMError } from "./errors";
import type { ChatMessage, ChatRequest, LLMProvider, Usage } from "./types";

export interface StructuredOptions {
  /** How many times the model may correct its output after a validation failure. */
  maxRepairs?: number;
}

export interface StructuredResult<T> {
  data: T;
  /** Sum over the first call and all repairs. */
  usage: Usage;
}

/**
 * Asks for JSON and returns it only if it satisfies `schema`.
 *
 * JSON mode guarantees valid syntax, not the right fields, so Zod has the final word. On failure the
 * model receives the validation errors and may correct itself; fields are never guessed or patched.
 */
export async function structuredOutput<T>(
  provider: LLMProvider,
  req: Omit<ChatRequest, "json">,
  schema: z.ZodType<T>,
  { maxRepairs = 1 }: StructuredOptions = {},
): Promise<StructuredResult<T>> {
  let messages = withSchemaInstruction(req.messages, schema);
  let usage: Usage | undefined;

  for (let repair = 0; ; repair++) {
    const res = await provider.chat({ ...req, messages, json: true });
    usage = usage ? addUsage(usage, res.usage) : res.usage;

    // Truncated JSON would be cut off at the same limit again, so a repair cannot help.
    if (res.finishReason === "length") {
      throw new LLMError("output_truncated", "Structured output was cut off; raise maxTokens or shrink the schema");
    }

    const parsed = parseJson(res.text, schema);
    if (parsed.ok) return { data: parsed.data, usage };
    if (repair >= maxRepairs) {
      throw new LLMError("schema_violation", `Structured output is invalid: ${parsed.problem}`);
    }

    messages = [
      ...messages,
      // DeepSeek may return only whitespace in JSON mode; an empty assistant turn would be rejected.
      ...(res.text.trim() ? [{ role: "assistant" as const, content: res.text }] : []),
      {
        role: "user",
        content: `The previous output is invalid:\n${parsed.problem}\nReturn the corrected JSON object only.`,
      },
    ];
  }
}

function withSchemaInstruction(messages: ChatMessage[], schema: z.ZodType): ChatMessage[] {
  // "input" describes what the model must write, before any Zod transform runs.
  const jsonSchema = JSON.stringify(z.toJSONSchema(schema, { io: "input" }));
  // The literal word "JSON" in the prompt is a precondition of JSON mode.
  const instruction = `Reply with a single JSON object that conforms to this JSON Schema:\n${jsonSchema}`;
  const [first, ...rest] = messages;
  return first?.role === "system"
    ? [{ role: "system", content: `${first.content}\n\n${instruction}` }, ...rest]
    : [{ role: "system", content: instruction }, ...messages];
}

type ParseOutcome<T> = { ok: true; data: T } | { ok: false; problem: string };

function parseJson<T>(text: string, schema: z.ZodType<T>): ParseOutcome<T> {
  const body = stripCodeFence(text);
  if (!body) return { ok: false, problem: "The output is empty." };

  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (err) {
    return { ok: false, problem: `Not valid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  const result = schema.safeParse(value);
  return result.success ? { ok: true, data: result.data } : { ok: false, problem: z.prettifyError(result.error) };
}

/** Some models wrap JSON in a Markdown fence even in JSON mode. */
function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  return /^```(?:json)?\s*\n([\s\S]*?)\n?```$/i.exec(trimmed)?.[1]?.trim() ?? trimmed;
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    model: b.model,
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    estimatedCostUsd:
      a.estimatedCostUsd === null || b.estimatedCostUsd === null ? null : a.estimatedCostUsd + b.estimatedCostUsd,
    latencyMs: a.latencyMs + b.latencyMs,
    attempts: a.attempts + b.attempts,
  };
}
