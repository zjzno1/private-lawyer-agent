import { and, eq, gt, lt, ne, sql } from "drizzle-orm";
import type { Database } from "./client";
import { conversations, sessions, users } from "./schema";

/** 账号所拥有对话的归属键。访客的键是 64 位十六进制字符，所以两者不会冲突。 */
export const accountOwner = (userId: string): string => `user:${userId}`;

export interface StoredUser {
  id: string;
  username: string;
  passwordHash: string;
}

export interface StoredSession {
  userId: string;
  username: string;
  expiresAt: Date;
}

/** 账号和登录会话的存储接口。 */
export interface AccountStore {
  /** 用户名已被占用时返回 undefined。 */
  createUser(username: string, passwordHash: string): Promise<StoredUser | undefined>;
  findUser(username: string): Promise<StoredUser | undefined>;
  getUser(id: string): Promise<StoredUser | undefined>;
  setPasswordHash(userId: string, passwordHash: string): Promise<void>;
  /** 删除账号，以及它的登录会话和对话。 */
  deleteUser(userId: string): Promise<void>;

  createSession(tokenHash: string, userId: string, expiresAt: Date): Promise<void>;
  /** 只返回没有过期的会话。 */
  findSession(tokenHash: string): Promise<StoredSession | undefined>;
  extendSession(tokenHash: string, expiresAt: Date): Promise<void>;
  deleteSession(tokenHash: string): Promise<void>;
  /** 让账号在所有地方退出登录，`keep` 对应的浏览器除外。 */
  deleteSessions(userId: string, keep?: string): Promise<number>;
  removeExpiredSessions(): Promise<number>;
}

/** 账号存储的 PostgreSQL 实现。 */
export function createAccountStore(db: Database): AccountStore {
  const columns = { id: users.id, username: users.username, passwordHash: users.passwordHash };
  return {
    async createUser(username, passwordHash) {
      const [created] = await db
        .insert(users)
        .values({ username, passwordHash })
        // 依靠数据库的唯一约束判断重名，而不是先查再插，避免两个请求同时注册同一个名字。
        .onConflictDoNothing({ target: users.username })
        .returning(columns);
      return created;
    },

    async findUser(username) {
      const [found] = await db.select(columns).from(users).where(eq(users.username, username));
      return found;
    },

    async getUser(id) {
      const [found] = await db.select(columns).from(users).where(eq(users.id, id));
      return found;
    },

    async setPasswordHash(userId, passwordHash) {
      await db.update(users).set({ passwordHash }).where(eq(users.id, userId));
    },

    async deleteUser(userId) {
      await db.transaction(async (tx) => {
        // 对话没有通过外键关联用户，因为访客也可以拥有对话，所以要单独删除。
        await tx.delete(conversations).where(eq(conversations.ownerHash, accountOwner(userId)));
        // 登录会话有级联外键，会随用户一起删除。
        await tx.delete(users).where(eq(users.id, userId));
      });
    },

    async createSession(tokenHash, userId, expiresAt) {
      await db.insert(sessions).values({ tokenHash, userId, expiresAt });
    },

    async findSession(tokenHash) {
      const [found] = await db
        .select({ userId: sessions.userId, username: users.username, expiresAt: sessions.expiresAt })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, sql`now()`)));
      return found;
    },

    async extendSession(tokenHash, expiresAt) {
      await db.update(sessions).set({ expiresAt }).where(eq(sessions.tokenHash, tokenHash));
    },

    async deleteSession(tokenHash) {
      await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
    },

    async deleteSessions(userId, keep) {
      const { rowCount } = await db
        .delete(sessions)
        .where(and(eq(sessions.userId, userId), keep ? ne(sessions.tokenHash, keep) : undefined));
      return rowCount ?? 0;
    },

    async removeExpiredSessions() {
      const { rowCount } = await db.delete(sessions).where(lt(sessions.expiresAt, sql`now()`));
      return rowCount ?? 0;
    },
  };
}
