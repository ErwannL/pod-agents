// Conversations du Pod (SEC-06) : chaque conversation appartient à UN utilisateur et à un agent.
// Toute lecture, écriture ou suppression est filtrée par l'utilisateur ; un id d'une autre
// personne se comporte exactement comme un id inexistant (null / false).
// Conservation : 90 jours (purge), suppression à la demande, effacement avec le compte.

import { randomUUID } from "node:crypto";

export interface Conversation {
  id: string;
  userId: string;
  agentId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredMessage {
  role: "user" | "assistant";
  text: string;
  createdAt: string;
}

export interface ConversationStore {
  create(userId: string, agentId: string, title: string): Promise<Conversation>;
  get(userId: string, agentId: string, id: string): Promise<Conversation | null>;
  list(userId: string, agentId: string, limit?: number): Promise<Conversation[]>;
  messages(userId: string, agentId: string, id: string, limit?: number): Promise<StoredMessage[]>;
  append(userId: string, agentId: string, id: string, messages: Array<Omit<StoredMessage, "createdAt">>): Promise<void>;
  delete(userId: string, agentId: string, id: string): Promise<boolean>;
  /** Effacement du compte : toutes les conversations de l'utilisateur, tous agents. */
  deleteUser(userId: string): Promise<number>;
  /** Export RGPD : toutes les conversations de l'utilisateur, avec leurs messages. */
  exportUser(userId: string): Promise<Array<Conversation & { messages: StoredMessage[] }>>;
  /** Purge : messages et conversations sans activité plus vieux que `before`. */
  purgeOlderThan(before: Date): Promise<{ conversations: number; messages: number }>;
}

export const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function conversationTitle(message: string): string {
  const one = message.replace(/\s+/g, " ").trim();
  return one.length > 80 ? `${one.slice(0, 79)}…` : one;
}

/** Implémentation mémoire (tests, développement). */
export class MemoryConversationStore implements ConversationStore {
  private readonly conversations = new Map<string, Conversation>();
  private readonly msgs = new Map<string, StoredMessage[]>();
  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  private owned(userId: string, agentId: string, id: string): Conversation | null {
    const c = this.conversations.get(id);
    return c && c.userId === userId && c.agentId === agentId ? c : null;
  }

  async create(userId: string, agentId: string, title: string): Promise<Conversation> {
    const at = this.now().toISOString();
    const c: Conversation = { id: randomUUID(), userId, agentId, title, createdAt: at, updatedAt: at };
    this.conversations.set(c.id, c);
    this.msgs.set(c.id, []);
    return { ...c };
  }

  async get(userId: string, agentId: string, id: string): Promise<Conversation | null> {
    const c = this.owned(userId, agentId, id);
    return c ? { ...c } : null;
  }

  async list(userId: string, agentId: string, limit = 50): Promise<Conversation[]> {
    return [...this.conversations.values()]
      .filter((c) => c.userId === userId && c.agentId === agentId)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .slice(0, limit)
      .map((c) => ({ ...c }));
  }

  async messages(userId: string, agentId: string, id: string, limit = 200): Promise<StoredMessage[]> {
    if (!this.owned(userId, agentId, id)) return [];
    return (this.msgs.get(id) ?? []).slice(-limit).map((m) => ({ ...m }));
  }

  async append(userId: string, agentId: string, id: string, messages: Array<Omit<StoredMessage, "createdAt">>): Promise<void> {
    const c = this.owned(userId, agentId, id);
    if (!c) throw new Error("Conversation introuvable.");
    const at = this.now().toISOString();
    this.msgs.get(id)!.push(...messages.map((m) => ({ ...m, createdAt: at })));
    c.updatedAt = at;
  }

  async delete(userId: string, agentId: string, id: string): Promise<boolean> {
    if (!this.owned(userId, agentId, id)) return false;
    this.conversations.delete(id);
    this.msgs.delete(id);
    return true;
  }

  async deleteUser(userId: string): Promise<number> {
    let n = 0;
    for (const c of [...this.conversations.values()]) {
      if (c.userId === userId) {
        this.conversations.delete(c.id);
        this.msgs.delete(c.id);
        n++;
      }
    }
    return n;
  }

  async exportUser(userId: string): Promise<Array<Conversation & { messages: StoredMessage[] }>> {
    return [...this.conversations.values()]
      .filter((c) => c.userId === userId)
      .map((c) => ({ ...c, messages: (this.msgs.get(c.id) ?? []).map((m) => ({ ...m })) }));
  }

  async purgeOlderThan(before: Date): Promise<{ conversations: number; messages: number }> {
    const cutoff = before.toISOString();
    let messages = 0;
    let conversations = 0;
    for (const [id, list] of this.msgs) {
      const kept = list.filter((m) => m.createdAt >= cutoff);
      messages += list.length - kept.length;
      this.msgs.set(id, kept);
    }
    for (const c of [...this.conversations.values()]) {
      if (c.updatedAt < cutoff) {
        messages += this.msgs.get(c.id)?.length ?? 0;
        this.conversations.delete(c.id);
        this.msgs.delete(c.id);
        conversations++;
      }
    }
    return { conversations, messages };
  }
}
