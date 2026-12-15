import { z } from "zod";

/**
 * Accounts have a name and a password, nothing else. Without an e-mail address nothing can be verified or
 * reset by mail, but nothing personal is collected either.
 */
export const AUTH_LIMITS = {
  usernameMin: 3,
  usernameMax: 32,
  /** NIST SP 800-63B: at least 8, no rules about character classes. */
  passwordMin: 8,
  /** Hashing cost grows with the input; a cap keeps one request from tying up the server. */
  passwordMax: 128,
} as const;

/** Compared without case, so "Alice" and "alice" cannot be two accounts. */
export const UsernameSchema = z
  .string()
  .trim()
  .min(AUTH_LIMITS.usernameMin, `用户名至少 ${AUTH_LIMITS.usernameMin} 个字符`)
  .max(AUTH_LIMITS.usernameMax, `用户名最多 ${AUTH_LIMITS.usernameMax} 个字符`)
  .regex(/^[A-Za-z0-9_-]+$/, "用户名只能包含字母、数字、下划线和短横线")
  .transform((v) => v.toLowerCase());

/** Not trimmed: spaces may be part of a password. */
export const PasswordSchema = z
  .string()
  .min(AUTH_LIMITS.passwordMin, `密码至少 ${AUTH_LIMITS.passwordMin} 个字符`)
  .max(AUTH_LIMITS.passwordMax, `密码最多 ${AUTH_LIMITS.passwordMax} 个字符`);

export const CredentialsSchema = z.strictObject({ username: UsernameSchema, password: PasswordSchema });
export type Credentials = z.input<typeof CredentialsSchema>;

/**
 * Logging in checks only the length cap: a password that is too short now may have been allowed when it
 * was set, and saying "too short" would tell a guesser something about the rules instead of "wrong".
 */
export const LoginSchema = z.strictObject({
  username: z.string().trim().min(1).max(AUTH_LIMITS.usernameMax).transform((v) => v.toLowerCase()),
  password: z.string().min(1).max(AUTH_LIMITS.passwordMax),
});

export const PasswordChangeSchema = z.strictObject({
  currentPassword: z.string().min(1).max(AUTH_LIMITS.passwordMax),
  newPassword: PasswordSchema,
});
export type PasswordChange = z.infer<typeof PasswordChangeSchema>;

export const AccountDeletionSchema = z.strictObject({ password: z.string().min(1).max(AUTH_LIMITS.passwordMax) });

export const AccountSchema = z.object({ username: z.string() });
export type Account = z.infer<typeof AccountSchema>;

/** Response of `GET /api/v1/auth/me`: null when nobody is logged in, so that the check is not an error. */
export const SessionInfoSchema = z.object({ account: AccountSchema.nullable() });
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

/** Response of logging in or registering. */
export const LoginResultSchema = z.object({
  account: AccountSchema,
  /** Conversations of this browser that were moved into the account. */
  claimedConversations: z.number().int(),
});
export type LoginResult = z.infer<typeof LoginResultSchema>;

/** Response of `GET /api/v1/runs?conversationId=`: the answer still being written for that conversation. */
export const ActiveRunSchema = z.object({ runId: z.string() });
