import type { Answer, Conversation, ConversationSummary, ConversationTurn, Step } from "@pla/shared";
import { and, asc, desc, eq, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "./client";
import { conversations, conversationTurns } from "./schema";

const MAX_LISTED = 100;
const MAX_TITLE_CHARS = 40;

/** 一轮等待回答的提问。 */
export interface OpenTurn {
  conversationId: string;
  position: number;
  /** 到这一轮为止（包含这一轮）的全部问答，最早的在前。 */
  turns: ConversationTurn[];
}

/** 每个方法都要传入归属者；别人的对话一律当作不存在处理。 */
export interface ConversationStore {
  list(ownerHash: string): Promise<ConversationSummary[]>;
  get(ownerHash: string, id: string): Promise<Conversation | undefined>;
  /** 保存一个问题；没有提供 id 时新建对话。 */
  ask(ownerHash: string, question: string, id?: string): Promise<OpenTurn | undefined>;
  /** 返回最后一轮，以便重新回答。 */
  reopen(ownerHash: string, id: string): Promise<OpenTurn | undefined>;
  /** 对话已被删除，或问题在此期间已有回答时，返回 false。 */
  saveAnswer(turn: OpenTurn, answer: Answer, steps: Step[]): Promise<boolean>;
  /** 删除对话及其全部问答。对话不存在时返回 false。 */
  remove(ownerHash: string, id: string): Promise<boolean>;
  /** 把一个归属者的全部对话转给另一个，例如访客登录后，转到账号名下。 */
  transfer(fromOwner: string, toOwner: string): Promise<number>;
  /** 删除 `days` 天没有使用的对话。返回删除的数量。 */
  removeExpired(days: number): Promise<number>;
}

/** 对话存储的 PostgreSQL 实现。 */
export function createConversationStore(db: Database): ConversationStore {
  // 查询条件同时限定 id 和归属者，权限检查就不会遗漏。
  const owned = (ownerHash: string, id: string) => and(eq(conversations.id, id), eq(conversations.ownerHash, ownerHash));
  const turnsOf = (tx: Pick<Database, "select">, id: string): Promise<(ConversationTurn & { position: number })[]> =>
    tx
      .select({
        position: conversationTurns.position,
        question: conversationTurns.question,
        answer: conversationTurns.answer,
        steps: conversationTurns.steps,
      })
      .from(conversationTurns)
      .where(eq(conversationTurns.conversationId, id))
      .orderBy(asc(conversationTurns.position));

  return {
    async list(ownerHash) {
      const rows = await db
        .select({ id: conversations.id, title: conversations.title, updatedAt: conversations.updatedAt })
        .from(conversations)
        .where(eq(conversations.ownerHash, ownerHash))
        .orderBy(desc(conversations.updatedAt))
        .limit(MAX_LISTED);
      return rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() }));
    },

    async get(ownerHash, id) {
      const [found] = await db
        .select({ id: conversations.id, title: conversations.title })
        .from(conversations)
        .where(owned(ownerHash, id));
      if (!found) return undefined;
      const turns = await turnsOf(db, id);
      return { ...found, turns: turns.map(({ question, answer, steps }) => ({ question, answer, steps })) };
    },

    async ask(ownerHash, question, id) {
      return db.transaction(async (tx) => {
        // 更新操作同时会锁住这一行，所以同时发送的两个问题会得到不同的序号。
        const [conversation] = id
          ? await tx
              .update(conversations)
              .set({ updatedAt: sql`now()` })
              .where(owned(ownerHash, id))
              .returning({ id: conversations.id })
          : await tx
              .insert(conversations)
              .values({ ownerHash, title: titleFrom(question) })
              .returning({ id: conversations.id });
        if (!conversation) return undefined;

        const earlier = id ? await turnsOf(tx, id) : [];
        const position = (earlier.at(-1)?.position ?? 0) + 1;
        await tx.insert(conversationTurns).values({ conversationId: conversation.id, position, question });
        return { conversationId: conversation.id, position, turns: [...earlier, { question, answer: null, steps: [] }] };
      });
    },

    async reopen(ownerHash, id) {
      const [found] = await db.select({ id: conversations.id }).from(conversations).where(owned(ownerHash, id));
      const turns = found ? await turnsOf(db, id) : [];
      const last = turns.at(-1);
      return last && { conversationId: id, position: last.position, turns };
    },

    async saveAnswer({ conversationId, position }, answer, steps) {
      const { rowCount } = await db
        .update(conversationTurns)
        .set({ answer, steps })
        .where(
          and(
            eq(conversationTurns.conversationId, conversationId),
            eq(conversationTurns.position, position),
            // 只在还没有回答时写入，避免覆盖已经保存的回答。
            isNull(conversationTurns.answer),
          ),
        );
      return rowCount === 1;
    },

    async remove(ownerHash, id) {
      const { rowCount } = await db.delete(conversations).where(owned(ownerHash, id));
      return rowCount === 1;
    },

    async transfer(fromOwner, toOwner) {
      if (fromOwner === toOwner) return 0;
      const { rowCount } = await db
        .update(conversations)
        .set({ ownerHash: toOwner })
        .where(eq(conversations.ownerHash, fromOwner));
      return rowCount ?? 0;
    },

    async removeExpired(days) {
      const { rowCount } = await db
        .delete(conversations)
        .where(lt(conversations.updatedAt, sql`now() - make_interval(days => ${days})`));
      return rowCount ?? 0;
    },
  };
}

/** 取问题的开头作为标题。按码点拆分，生僻字和表情符号不会被截成两半。 */
function titleFrom(question: string): string {
  const chars = [...question.replace(/\s+/g, " ").trim()];
  return chars.length > MAX_TITLE_CHARS ? `${chars.slice(0, MAX_TITLE_CHARS).join("")}…` : chars.join("");
}
