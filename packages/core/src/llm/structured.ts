import { z } from "zod";
import { LLMError } from "./errors";
import type { ChatMessage, ChatRequest, LLMProvider, Usage } from "./types";
import { addUsage } from "./usage";

export interface StructuredOptions {
  /** 校验失败后，最多让模型修正几次。 */
  maxRepairs?: number;
}

export interface StructuredResult<T> {
  data: T;
  /** 第一次调用和所有修正的用量之和。 */
  usage: Usage;
}

/**
 * 要求模型输出 JSON，只有符合 `schema` 才返回。
 * JSON 模式只保证语法正确，不保证字段正确，所以最终由 Zod 判断。失败时把校验错误发给模型，让它自己修正；
 * 绝不猜测或填补字段。
 */
export async function structuredOutput<T>(
  provider: LLMProvider,
  req: Omit<ChatRequest, "json">,
  schema: z.ZodType<T>,
  { maxRepairs = 1 }: StructuredOptions = {},
): Promise<StructuredResult<T>> {
  let messages = withSchemaInstruction(req.messages, schema);
  let usage: Usage | undefined;
  // 推理 token 也占用输出上限，而且同样的请求，推理长度每次相差很大。
  let mayRestart = (req.thinking ?? "off") !== "off";

  // 循环在三种情况下结束：校验通过、修正次数用完、输出被截断。
  for (let repair = 0; ; ) {
    const res = await provider.chat({ ...req, messages, json: true });
    usage = usage ? addUsage(usage, res.usage) : res.usage;

    // 被截断的 JSON 无法修复。只有当原因是推理过长时，重新请求才有意义。
    if (res.finishReason === "length") {
      if (mayRestart) {
        mayRestart = false;
        continue;
      }
      throw new LLMError("output_truncated", "Structured output was cut off; raise maxTokens or shrink the schema");
    }

    const parsed = parseJson(res.text, schema);
    if (parsed.ok) return { data: parsed.data, usage };
    if (repair++ >= maxRepairs) {
      throw new LLMError("schema_violation", `Structured output is invalid: ${parsed.problem}`);
    // 把错误的输出和校验问题追加到对话中，让模型看着问题修正。
    }

    messages = [
      ...messages,
      // DeepSeek 在 JSON 模式下可能只返回空白；空的 assistant 消息会被接口拒绝。
      ...(res.text.trim() ? [{ role: "assistant" as const, content: res.text }] : []),
      {
        role: "user",
        content: `The previous output is invalid:\n${parsed.problem}\nReturn the corrected JSON object only.`,
      },
    ];
  }
}

/** 把 JSON Schema 写进系统提示词；没有系统提示词时新建一条。 */
function withSchemaInstruction(messages: ChatMessage[], schema: z.ZodType): ChatMessage[] {
  // "input" 描述的是模型要写的内容，即 Zod 转换之前的格式。
  const jsonSchema = JSON.stringify(z.toJSONSchema(schema, { io: "input" }));
  // 提示词中必须出现 "JSON" 这个词，这是使用 JSON 模式的前提。
  const instruction = `Reply with a single JSON object that conforms to this JSON Schema:\n${jsonSchema}`;
  const [first, ...rest] = messages;
  return first?.role === "system"
    ? [{ role: "system", content: `${first.content}\n\n${instruction}` }, ...rest]
    : [{ role: "system", content: instruction }, ...messages];
}

/** 解析结果。用返回值而不是异常，因为失败是预期内的情况，后面还要修正。 */
type ParseOutcome<T> = { ok: true; data: T } | { ok: false; problem: string };

/** 解析并校验模型输出，返回数据或问题描述。 */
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

/** 有些模型即使在 JSON 模式下，也会用 Markdown 代码块包住 JSON。 */
function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  return /^```(?:json)?\s*\n([\s\S]*?)\n?```$/i.exec(trimmed)?.[1]?.trim() ?? trimmed;
}
