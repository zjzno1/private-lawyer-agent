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

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** The logged-in account, or null. */
export async function getAccount(signal?: AbortSignal): Promise<Account | null> {
  return SessionInfoSchema.parse(await (await request("/auth/me", { signal })).json()).account;
}

/** The visitor token goes along, so that this browser's conversations move into the account. */
export async function logIn(credentials: Credentials): Promise<LoginResult> {
  return LoginResultSchema.parse(await (await request("/auth/login", json(credentials))).json());
}

export async function register(credentials: Credentials): Promise<LoginResult> {
  return LoginResultSchema.parse(await (await request("/auth/register", json(credentials))).json());
}

export async function logOut(): Promise<void> {
  await request("/auth/logout", { method: "POST" });
  forgetVisitor();
}

export async function changePassword(change: PasswordChange): Promise<void> {
  await request("/auth/password", json(change));
}

export async function deleteAccount(password: string): Promise<void> {
  await request("/auth/account", { ...json({ password }), method: "DELETE" });
  forgetVisitor();
}

/** Whoever uses this browser next must neither continue the conversations nor spend the key. */
function forgetVisitor(): void {
  resetVisitorToken();
  setApiKey(undefined);
}
