import { accountOwner, type AccountStore, type ConversationStore, type RateLimitStore } from "@pla/db";
import type { Account, ApiError, LoginResult } from "@pla/shared";
import { createHash, randomBytes } from "node:crypto";
import { DEFAULT_PARAMS, hashPassword, verifyDummy, verifyPassword, type ScryptParams } from "./passwords";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

export interface AuthLimits {
  /** Logins, sign-ups and password checks from one address per hour. */
  perAddressPerHour: number;
  /** Login attempts for one name per hour, from any address: stops guessing spread over many addresses. */
  perUsernamePerHour: number;
}

export interface AuthOptions {
  /** A session ends after this many days without use. */
  sessionDays?: number;
  limits?: AuthLimits;
  params?: ScryptParams;
  clock?: () => number;
}

/** The logged-in account behind a request. */
export interface Session {
  userId: string;
  username: string;
  /** Owner key of the account's conversations. */
  owner: string;
  tokenHash: string;
  /** Set when the session was extended: the cookie must be sent again with the new lifetime. */
  renewedUntil?: Date;
}

export type AuthResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 401 | 403 | 409 | 429; error: ApiError; retryAfterSeconds?: number };
export interface LoggedIn extends LoginResult {
  token: string;
  expiresAt: Date;
}

export interface AuthService {
  register(username: string, password: string, address: string, visitorOwner?: string): Promise<AuthResult<LoggedIn>>;
  login(username: string, password: string, address: string, visitorOwner?: string): Promise<AuthResult<LoggedIn>>;
  /** The session for a cookie token, or undefined if it is unknown or expired. */
  session(token: string): Promise<Session | undefined>;
  logout(session: Session): Promise<void>;
  /** Also logs out every other browser: whoever knew the old password may be logged in somewhere. */
  changePassword(session: Session, current: string, next: string, address: string): Promise<AuthResult<void>>;
  deleteAccount(session: Session, password: string, address: string): Promise<AuthResult<void>>;
  removeExpired(): Promise<number>;
}

const DEFAULT_LIMITS: AuthLimits = { perAddressPerHour: 30, perUsernamePerHour: 10 };
/** The same message whether the name or the password is wrong, so a guesser does not learn which names exist. */
const WRONG: ApiError = { code: "unauthorized", message: "用户名或密码不正确。" };

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export function createAuthService(
  accounts: AccountStore,
  conversations: Pick<ConversationStore, "transfer">,
  counters: RateLimitStore,
  { sessionDays = 30, limits = DEFAULT_LIMITS, params = DEFAULT_PARAMS, clock = () => Date.now() }: AuthOptions = {},
): AuthService {
  const lifetime = sessionDays * DAY;

  /** Counts the attempt; a rejected attempt is not counted. */
  async function throttle(address: string, username?: string): Promise<AuthResult<void>> {
    const now = clock();
    const hour = new Date(Math.floor(now / HOUR) * HOUR);
    const buckets = [
      { key: `auth:address:${address}`, windowStart: hour, limit: limits.perAddressPerHour },
      ...(username ? [{ key: `auth:user:${username}`, windowStart: hour, limit: limits.perUsernamePerHour }] : []),
    ];
    if ((await counters.take(buckets)) < 0) return { ok: true, value: undefined };
    const retryAfterSeconds = Math.max(1, Math.ceil((hour.getTime() + HOUR - now) / 1000));
    const minutes = Math.ceil(retryAfterSeconds / 60);
    return { ok: false, status: 429, retryAfterSeconds, error: { code: "rate_limited", message: `尝试次数过多，请 ${minutes} 分钟后再试。` } };
  }

  async function startSession(user: { id: string; username: string }, visitorOwner?: string): Promise<LoggedIn> {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(clock() + lifetime);
    await accounts.createSession(hashToken(token), user.id, expiresAt);
    // What this browser asked before logging in is the user's own, so it goes with them into the account.
    const claimedConversations = visitorOwner ? await conversations.transfer(visitorOwner, accountOwner(user.id)) : 0;
    const account: Account = { username: user.username };
    return { token, expiresAt, account, claimedConversations };
  }

  /** Checks the password of a logged-in user, upgrading the hash if it is old. */
  async function checkPassword(userId: string, password: string): Promise<boolean> {
    const user = await accounts.getUser(userId);
    if (!user) return false;
    const { ok, needsRehash } = await verifyPassword(password, user.passwordHash, params);
    if (needsRehash) await accounts.setPasswordHash(user.id, await hashPassword(password, params));
    return ok;
  }

  return {
    async register(username, password, address, visitorOwner) {
      const allowed = await throttle(address);
      if (!allowed.ok) return allowed;
      const user = await accounts.createUser(username, await hashPassword(password, params));
      if (!user) return { ok: false, status: 409, error: { code: "conflict", message: "这个用户名已被使用。" } };
      return { ok: true, value: await startSession(user, visitorOwner) };
    },

    async login(username, password, address, visitorOwner) {
      const allowed = await throttle(address, username);
      if (!allowed.ok) return allowed;
      const user = await accounts.findUser(username);
      if (!user) {
        await verifyDummy(password);
        return { ok: false, status: 401, error: WRONG };
      }
      const { ok, needsRehash } = await verifyPassword(password, user.passwordHash, params);
      if (!ok) return { ok: false, status: 401, error: WRONG };
      if (needsRehash) await accounts.setPasswordHash(user.id, await hashPassword(password, params));
      return { ok: true, value: await startSession(user, visitorOwner) };
    },

    async session(token) {
      const tokenHash = hashToken(token);
      const found = await accounts.findSession(tokenHash);
      if (!found) return undefined;
      const session: Session = { userId: found.userId, username: found.username, owner: accountOwner(found.userId), tokenHash };
      // Extended at most about once a day instead of on every request, which would be a write per request.
      if (found.expiresAt.getTime() - clock() < lifetime - DAY) {
        session.renewedUntil = new Date(clock() + lifetime);
        await accounts.extendSession(tokenHash, session.renewedUntil);
      }
      return session;
    },

    logout: (session) => accounts.deleteSession(session.tokenHash),

    async changePassword(session, current, next, address) {
      const allowed = await throttle(address, session.username);
      if (!allowed.ok) return allowed;
      if (!(await checkPassword(session.userId, current))) {
        return { ok: false, status: 403, error: { code: "forbidden", message: "当前密码不正确。" } };
      }
      await accounts.setPasswordHash(session.userId, await hashPassword(next, params));
      await accounts.deleteSessions(session.userId, session.tokenHash);
      return { ok: true, value: undefined };
    },

    async deleteAccount(session, password, address) {
      const allowed = await throttle(address, session.username);
      if (!allowed.ok) return allowed;
      if (!(await checkPassword(session.userId, password))) {
        return { ok: false, status: 403, error: { code: "forbidden", message: "密码不正确。" } };
      }
      await accounts.deleteUser(session.userId);
      return { ok: true, value: undefined };
    },

    removeExpired: () => accounts.removeExpiredSessions(),
  };
}
