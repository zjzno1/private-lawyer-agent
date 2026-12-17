import { z } from "zod";

/** 账号只有用户名和密码，没有其他信息。没有邮箱就不能验证身份或通过邮件重置密码，但也不会收集任何个人信息。 */
export const AUTH_LIMITS = {
  usernameMin: 3,
  usernameMax: 32,
  /** 依据 NIST SP 800-63B：至少 8 位，不强制要求字符种类。 */
  passwordMin: 8,
  /** 哈希的开销随输入长度增加；设置上限可以避免单个请求拖垮服务器。 */
  passwordMax: 128,
} as const;

/** 比较时不区分大小写，这样 "Alice" 和 "alice" 不会成为两个账号。 */
export const UsernameSchema = z
  .string()
  .trim()
  .min(AUTH_LIMITS.usernameMin, `用户名至少 ${AUTH_LIMITS.usernameMin} 个字符`)
  .max(AUTH_LIMITS.usernameMax, `用户名最多 ${AUTH_LIMITS.usernameMax} 个字符`)
  .regex(/^[A-Za-z0-9_-]+$/, "用户名只能包含字母、数字、下划线和短横线")
  .transform((v) => v.toLowerCase());

/** 不去除首尾空格：空格也可能是密码的一部分。 */
export const PasswordSchema = z
  .string()
  .min(AUTH_LIMITS.passwordMin, `密码至少 ${AUTH_LIMITS.passwordMin} 个字符`)
  .max(AUTH_LIMITS.passwordMax, `密码最多 ${AUTH_LIMITS.passwordMax} 个字符`);

/** 注册时的请求体。strictObject 会拒绝多余的字段。 */
export const CredentialsSchema = z.strictObject({ username: UsernameSchema, password: PasswordSchema });
export type Credentials = z.input<typeof CredentialsSchema>;

/**
 * 登录时只检查长度上限：现在看来太短的密码，设置时可能是允许的；而且提示“太短”会让猜密码的人了解规则，
 * 不如统一提示“错误”。
 */
export const LoginSchema = z.strictObject({
  username: z.string().trim().min(1).max(AUTH_LIMITS.usernameMax).transform((v) => v.toLowerCase()),
  password: z.string().min(1).max(AUTH_LIMITS.passwordMax),
});

/** 修改密码时的请求体，需要再次输入当前密码。 */
export const PasswordChangeSchema = z.strictObject({
  currentPassword: z.string().min(1).max(AUTH_LIMITS.passwordMax),
  newPassword: PasswordSchema,
});
export type PasswordChange = z.infer<typeof PasswordChangeSchema>;

/** 删除账号时的请求体，需要输入密码确认。 */
export const AccountDeletionSchema = z.strictObject({ password: z.string().min(1).max(AUTH_LIMITS.passwordMax) });

export const AccountSchema = z.object({ username: z.string() });
export type Account = z.infer<typeof AccountSchema>;

/** `GET /api/v1/auth/me` 的响应：未登录时为 null，这样检查登录状态就不会产生错误。 */
export const SessionInfoSchema = z.object({ account: AccountSchema.nullable() });
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

/** 登录或注册的响应。 */
export const LoginResultSchema = z.object({
  account: AccountSchema,
  /** 这个浏览器的对话中，有多少条转移到了账号下。 */
  claimedConversations: z.number().int(),
});
export type LoginResult = z.infer<typeof LoginResultSchema>;

/** `GET /api/v1/runs?conversationId=` 的响应：该对话中仍在生成的回答。 */
export const ActiveRunSchema = z.object({ runId: z.string() });
