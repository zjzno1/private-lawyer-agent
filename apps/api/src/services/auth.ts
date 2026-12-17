import { accountOwner, type AccountStore, type ConversationStore, type RateLimitStore } from "@pla/db";
import type { Account, ApiError, LoginResult } from "@pla/shared";
import { createHash, randomBytes } from "node:crypto";
import { DEFAULT_PARAMS, hashPassword, verifyDummy, verifyPassword, type ScryptParams } from "./passwords";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

export interface AuthLimits {
  /** 每个地址每小时的登录、注册和密码校验次数。 */
  perAddressPerHour: number;
  /** 每个用户名每小时的登录次数，不区分地址：防止利用大量地址分散猜密码。 */
  perUsernamePerHour: number;
}

export interface AuthOptions {
  /** 连续这么多天不使用，会话就会失效。 */
  sessionDays?: number;
  limits?: AuthLimits;
  params?: ScryptParams;
  clock?: () => number;
}

/** 请求背后的已登录账号。 */
export interface Session {
  userId: string;
  username: string;
  /** 该账号对话的归属键。 */
  owner: string;
  tokenHash: string;
  /** 会话被延长时才有值：需要以新的有效期重新发送 cookie。 */
  renewedUntil?: Date;
}

// 可预期的失败用返回值表示，而不是抛出异常，调用方必须处理。
export type AuthResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 401 | 403 | 409 | 429; error: ApiError; retryAfterSeconds?: number };
export interface LoggedIn extends LoginResult {
  token: string;
  expiresAt: Date;
}

export interface AuthService {
  register(username: string, password: string, address: string, visitorOwner?: string): Promise<AuthResult<LoggedIn>>;
  login(username: string, password: string, address: string, visitorOwner?: string): Promise<AuthResult<LoggedIn>>;
  /** cookie 令牌对应的会话；未知或过期时返回 undefined。 */
  session(token: string): Promise<Session | undefined>;
  logout(session: Session): Promise<void>;
  /** 同时让其他所有浏览器退出登录：知道旧密码的人可能正在某处登录着。 */
  changePassword(session: Session, current: string, next: string, address: string): Promise<AuthResult<void>>;
  deleteAccount(session: Session, password: string, address: string): Promise<AuthResult<void>>;
  removeExpired(): Promise<number>;
}

const DEFAULT_LIMITS: AuthLimits = { perAddressPerHour: 30, perUsernamePerHour: 10 };
/** 用户名错误和密码错误使用同样的提示，猜密码的人就无法得知哪些用户名存在。 */
const WRONG: ApiError = { code: "unauthorized", message: "用户名或密码不正确。" };

// 数据库只保存令牌的哈希。令牌本身足够随机，用 SHA-256 就可以了。
export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** 账号服务：注册、登录、会话和密码管理。 */
export function createAuthService(
  accounts: AccountStore,
  conversations: Pick<ConversationStore, "transfer">,
  counters: RateLimitStore,
  { sessionDays = 30, limits = DEFAULT_LIMITS, params = DEFAULT_PARAMS, clock = () => Date.now() }: AuthOptions = {},
): AuthService {
  const lifetime = sessionDays * DAY;

  /** 对本次尝试计数；被拒绝的尝试不计数。 */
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

  /** 创建会话：生成随机令牌，保存它的哈希，把令牌交给浏览器。 */
  async function startSession(user: { id: string; username: string }, visitorOwner?: string): Promise<LoggedIn> {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(clock() + lifetime);
    await accounts.createSession(hashToken(token), user.id, expiresAt);
    // 这个浏览器在登录之前的提问属于用户本人，所以一起转移到账号下。
    const claimedConversations = visitorOwner ? await conversations.transfer(visitorOwner, accountOwner(user.id)) : 0;
    const account: Account = { username: user.username };
    return { token, expiresAt, account, claimedConversations };
  }

  /** 校验已登录用户的密码；如果哈希使用的是旧参数，就顺便升级。 */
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
        // 用户不存在时也花费同样的时间，不让响应时间泄露这一点。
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
      // 最多大约每天延长一次，而不是每个请求都延长，否则每个请求都要写一次数据库。
      if (found.expiresAt.getTime() - clock() < lifetime - DAY) {
        session.renewedUntil = new Date(clock() + lifetime);
        await accounts.extendSession(tokenHash, session.renewedUntil);
      }
      return session;
    },

    logout: (session) => accounts.deleteSession(session.tokenHash),

    // 修改密码和注销账号都要再次输入密码，防止有人在未锁屏的电脑上操作。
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
