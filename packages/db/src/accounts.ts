import { and, eq, gt, lt, ne, sql } from "drizzle-orm";
import type { Database } from "./client";
import { conversations, sessions, users } from "./schema";

/** The owner key of an account's conversations. Visitor keys are 64 hex characters, so the two never meet. */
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

export interface AccountStore {
  /** Returns undefined if the name is taken. */
  createUser(username: string, passwordHash: string): Promise<StoredUser | undefined>;
  findUser(username: string): Promise<StoredUser | undefined>;
  getUser(id: string): Promise<StoredUser | undefined>;
  setPasswordHash(userId: string, passwordHash: string): Promise<void>;
  /** Deletes the account, its sessions and its conversations. */
  deleteUser(userId: string): Promise<void>;

  createSession(tokenHash: string, userId: string, expiresAt: Date): Promise<void>;
  /** Only a session that has not expired. */
  findSession(tokenHash: string): Promise<StoredSession | undefined>;
  extendSession(tokenHash: string, expiresAt: Date): Promise<void>;
  deleteSession(tokenHash: string): Promise<void>;
  /** Logs the account out everywhere, except in the browser whose session is `keep`. */
  deleteSessions(userId: string, keep?: string): Promise<number>;
  removeExpiredSessions(): Promise<number>;
}

export function createAccountStore(db: Database): AccountStore {
  const columns = { id: users.id, username: users.username, passwordHash: users.passwordHash };
  return {
    async createUser(username, passwordHash) {
      const [created] = await db
        .insert(users)
        .values({ username, passwordHash })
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
        // Conversations are not tied to the user by a foreign key, as visitors own them too.
        await tx.delete(conversations).where(eq(conversations.ownerHash, accountOwner(userId)));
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
