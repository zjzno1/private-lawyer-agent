import {
  LoginResultSchema,
  SessionInfoSchema,
  type Account,
  type Credentials,
  type LoginResult,
  type PasswordChange,
} from "@pla/shared";
import { setApiKey } from "./api-key";
import { request } from "./chat-client";
import { resetVisitorToken } from "./visitor";

// 生成携带 JSON 请求体的 POST 请求参数。
const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** 已登录的账号；未登录时为 null。 */
export async function getAccount(signal?: AbortSignal): Promise<Account | null> {
  return SessionInfoSchema.parse(await (await request("/auth/me", { signal })).json()).account;
}

/** 会带上访客令牌，这样这个浏览器中的对话就会转移到账号下。 */
export async function logIn(credentials: Credentials): Promise<LoginResult> {
  return LoginResultSchema.parse(await (await request("/auth/login", json(credentials))).json());
}

/** 注册并登录，同样会转移对话。 */
export async function register(credentials: Credentials): Promise<LoginResult> {
  return LoginResultSchema.parse(await (await request("/auth/register", json(credentials))).json());
}

/** 退出登录，并换一个新的访客身份。 */
export async function logOut(): Promise<void> {
  await request("/auth/logout", { method: "POST" });
  forgetVisitor();
}

/** 修改密码。其他设备会退出登录。 */
export async function changePassword(change: PasswordChange): Promise<void> {
  await request("/auth/password", json(change));
}

/** 注销账号，并换一个新的访客身份。 */
export async function deleteAccount(password: string): Promise<void> {
  await request("/auth/account", { ...json({ password }), method: "DELETE" });
  forgetVisitor();
}

/** 下一个用这个浏览器的人，既不能接着看对话，也不能花这个密钥。 */
function forgetVisitor(): void {
  resetVisitorToken();
  setApiKey(undefined);
}
