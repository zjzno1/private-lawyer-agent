import type { Answer, Conversation, ConversationSummary, ConversationTurn, Step } from "@pla/shared";
import { and, asc, desc, eq, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "./client";
import { conversations, conversationTurns } from "./schema";

const MAX_LISTED = 100;
const MAX_TITLE_CHARS = 40;

export interface OpenTurn {
  conversationId: string;
  position: number;
  /** Every turn up to and including this one, oldest first. */
  turns: ConversationTurn[];
}

/** Every method takes the owner, and treats a conversation of somebody else like one that does not exist. */
export interface ConversationStore {
  list(ownerHash: string): Promise<ConversationSummary[]>;
  get(ownerHash: string, id: string): Promise<Conversation | undefined>;
  /** Stores a question, in a new conversation if no id is given. */
  ask(ownerHash: string, question: string, id?: string): Promise<OpenTurn | undefined>;
  /** Returns the last turn, to answer it again. */
  reopen(ownerHash: string, id: string): Promise<OpenTurn | undefined>;
  /** Returns false if the conversation is gone or the question has been answered in the meantime. */
  saveAnswer(turn: OpenTurn, answer: Answer, steps: Step[]): Promise<boolean>;
  /** Deletes the conversation with all its turns. Returns false if there was none. */
  remove(ownerHash: string, id: string): Promise<boolean>;
  /** Gives every conversation of one owner to another, e.g. a visitor's to the account they log in to. */
  transfer(fromOwner: string, toOwner: string): Promise<number>;
  /** Deletes what has not been used for `days` days. Returns the number of conversations deleted. */
  removeExpired(days: number): Promise<number>;
}

export function createConversationStore(db: Database): ConversationStore {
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
        // The update also locks the row, so two questions sent at once get different positions.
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

/** The start of the question. Splitting by code point keeps rare characters and emoji whole. */
function titleFrom(question: string): string {
  const chars = [...question.replace(/\s+/g, " ").trim()];
  return chars.length > MAX_TITLE_CHARS ? `${chars.slice(0, MAX_TITLE_CHARS).join("")}…` : chars.join("");
}
