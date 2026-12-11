import type { ConversationStore } from "@pla/db";
import { VisitorTokenSchema, type Conversation, type ConversationList } from "@pla/shared";
import { createHash } from "node:crypto";

/**
 * Turns an `Authorization` header into the key that conversations are stored under. A plain hash is enough:
 * the token is long and random, so unlike a password it cannot be found by trying.
 */
export function ownerFrom(authorization: string | undefined): string | undefined {
  const token = VisitorTokenSchema.safeParse(authorization?.replace(/^Bearer /i, ""));
  return token.success ? createHash("sha256").update(token.data).digest("hex") : undefined;
}

export interface ConversationService {
  list(owner: string): Promise<ConversationList>;
  get(owner: string, id: string): Promise<Conversation | undefined>;
  remove(owner: string, id: string): Promise<boolean>;
}

export function createConversationService(store: ConversationStore, retentionDays: number): ConversationService {
  return {
    list: async (owner) => ({ conversations: await store.list(owner), retentionDays }),
    get: (owner, id) => store.get(owner, id),
    remove: (owner, id) => store.remove(owner, id),
  };
}
