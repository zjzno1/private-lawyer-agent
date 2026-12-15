/**
 * Describes an error without user data. A failed query carries its parameters in the message, here the
 * questions and answers, so only the driver's own code and message are used. Never log `detail`: PostgreSQL
 * quotes the whole row there.
 */
export function describeError(err: unknown): string {
  if (!(err instanceof Error)) return "unknown error";
  if (!("query" in err && "params" in err)) return err.stack ?? `${err.name}: ${err.message}`;
  const cause = err.cause;
  if (!(cause instanceof Error)) return "database query failed";
  const code = "code" in cause ? ` ${String(cause.code)}` : "";
  return `database query failed:${code} ${cause.message}`;
}
