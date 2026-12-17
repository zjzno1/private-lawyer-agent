import type { ConversationStore } from "@pla/db";
import { VisitorTokenSchema, type Conversation, type ConversationList } from "@pla/shared";
import { createHash } from "node:crypto";

/** 把 `Authorization` 请求头转换为保存对话所用的键。普通哈希就足够了：令牌又长又随机，不像密码那样可以被试出来。 */
export function ownerFrom(authorization: string | undefined): string | undefined {
  const token = VisitorTokenSchema.safeParse(authorization?.replace(/^Bearer /i, ""));
  return token.success ? createHash("sha256").update(token.data).digest("hex") : undefined;
}

export interface ConversationService {
  list(owner: string): Promise<ConversationList>;
  get(owner: string, id: string): Promise<Conversation | undefined>;
  remove(owner: string, id: string): Promise<boolean>;
}

/** 历史对话服务。store 负责检查归属，这里只补充保留天数。 */
export function createConversationService(store: ConversationStore, retentionDays: number): ConversationService {
  return {
    list: async (owner) => ({ conversations: await store.list(owner), retentionDays }),
    get: (owner, id) => store.get(owner, id),
    remove: (owner, id) => store.remove(owner, id),
  };
}
