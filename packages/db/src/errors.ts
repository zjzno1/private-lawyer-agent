/**
 * 描述错误，但不包含用户数据。查询失败时，错误消息中带有参数，也就是用户的问题和回答，
 * 所以只使用驱动自身的代码和消息。绝不能记录 `detail`：PostgreSQL 会在其中引用整行数据。
 */
export function describeError(err: unknown): string {
  if (!(err instanceof Error)) return "unknown error";
  // 有 query 和 params 字段的是 Drizzle 的查询错误；其他错误可以照常输出。
  if (!("query" in err && "params" in err)) return err.stack ?? `${err.name}: ${err.message}`;
  const cause = err.cause;
  if (!(cause instanceof Error)) return "database query failed";
  const code = "code" in cause ? ` ${String(cause.code)}` : "";
  return `database query failed:${code} ${cause.message}`;
}
