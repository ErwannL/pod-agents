// Conversations sur MySQL (base propre au Pod). Schéma : `schema.sql`.
// Chaque requête filtre par `user_id` (SEC-06). Les suppressions massives (purge, effacement)
// se font par lots pour ne pas bloquer la base.

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Conversation, ConversationStore, StoredMessage } from "./store.ts";

/** Sous-ensemble de `mysql2/promise` Pool utilisé ici (injectable en test). */
export interface SqlExecutor {
  execute(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
  query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
}

interface ConversationRow {
  id: string;
  user_id: string;
  agent_id: string;
  title: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface MessageRow {
  conversation_id?: string;
  role: "user" | "assistant";
  text: string;
  created_at: Date | string;
}

const BATCH = 1_000;

export class MysqlConversationStore implements ConversationStore {
  private readonly db: SqlExecutor;
  private readonly now: () => Date;

  constructor(db: SqlExecutor, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  /** Crée les tables si besoin (`POD_DB_MIGRATE=1`). */
  async migrate(schemaPath = new URL("./schema.sql", import.meta.url)): Promise<void> {
    const sql = await readFile(schemaPath, "utf8");
    for (const statement of sql
      .split(/;\s*\n/)
      .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
      .filter(Boolean)) {
      await this.db.query(statement);
    }
  }

  async create(userId: string, agentId: string, title: string): Promise<Conversation> {
    const at = this.now();
    const id = randomUUID();
    await this.db.execute(
      "INSERT INTO pod_conversations (id, user_id, agent_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      [id, userId, agentId, title.slice(0, 200), at, at],
    );
    return { id, userId, agentId, title: title.slice(0, 200), createdAt: at.toISOString(), updatedAt: at.toISOString() };
  }

  async get(userId: string, agentId: string, id: string): Promise<Conversation | null> {
    const [rows] = await this.db.execute(
      "SELECT id, user_id, agent_id, title, created_at, updated_at FROM pod_conversations WHERE id = ? AND user_id = ? AND agent_id = ?",
      [id, userId, agentId],
    );
    const row = (rows as ConversationRow[])[0];
    return row ? toConversation(row) : null;
  }

  async list(userId: string, agentId: string, limit = 50): Promise<Conversation[]> {
    const [rows] = await this.db.execute(
      `SELECT id, user_id, agent_id, title, created_at, updated_at FROM pod_conversations
       WHERE user_id = ? AND agent_id = ? ORDER BY updated_at DESC LIMIT ${clampInt(limit, 1, 200)}`,
      [userId, agentId],
    );
    return (rows as ConversationRow[]).map(toConversation);
  }

  async messages(userId: string, agentId: string, id: string, limit = 200): Promise<StoredMessage[]> {
    const [rows] = await this.db.execute(
      `SELECT m.role, m.text, m.created_at FROM pod_messages m
       JOIN pod_conversations c ON c.id = m.conversation_id
       WHERE m.conversation_id = ? AND m.user_id = ? AND c.user_id = ? AND c.agent_id = ?
       ORDER BY m.id DESC LIMIT ${clampInt(limit, 1, 1000)}`,
      [id, userId, userId, agentId],
    );
    return (rows as MessageRow[]).reverse().map(toMessage);
  }

  async append(userId: string, agentId: string, id: string, messages: Array<Omit<StoredMessage, "createdAt">>): Promise<void> {
    if (messages.length === 0) return;
    const at = this.now();
    const [res] = await this.db.execute(
      "UPDATE pod_conversations SET updated_at = ? WHERE id = ? AND user_id = ? AND agent_id = ?",
      [at, id, userId, agentId],
    );
    if (affected(res) === 0) throw new Error("Conversation introuvable.");
    const placeholders = messages.map(() => "(?, ?, ?, ?, ?)").join(", ");
    await this.db.execute(
      `INSERT INTO pod_messages (conversation_id, user_id, role, text, created_at) VALUES ${placeholders}`,
      messages.flatMap((m) => [id, userId, m.role, m.text, at]),
    );
  }

  async delete(userId: string, agentId: string, id: string): Promise<boolean> {
    const [res] = await this.db.execute("DELETE FROM pod_conversations WHERE id = ? AND user_id = ? AND agent_id = ?", [
      id,
      userId,
      agentId,
    ]);
    return affected(res) > 0;
  }

  async deleteUser(userId: string): Promise<number> {
    for (;;) {
      const [res] = await this.db.execute(`DELETE FROM pod_messages WHERE user_id = ? LIMIT ${BATCH}`, [userId]);
      if (affected(res) < BATCH) break;
    }
    let total = 0;
    for (;;) {
      const [res] = await this.db.execute(`DELETE FROM pod_conversations WHERE user_id = ? LIMIT ${BATCH}`, [userId]);
      total += affected(res);
      if (affected(res) < BATCH) break;
    }
    return total;
  }

  async exportUser(userId: string): Promise<Array<Conversation & { messages: StoredMessage[] }>> {
    const [convRows] = await this.db.execute(
      "SELECT id, user_id, agent_id, title, created_at, updated_at FROM pod_conversations WHERE user_id = ? ORDER BY created_at",
      [userId],
    );
    const [msgRows] = await this.db.execute(
      "SELECT conversation_id, role, text, created_at FROM pod_messages WHERE user_id = ? ORDER BY id",
      [userId],
    );
    const byConv = new Map<string, StoredMessage[]>();
    for (const m of msgRows as MessageRow[]) {
      const list = byConv.get(m.conversation_id!) ?? [];
      list.push(toMessage(m));
      byConv.set(m.conversation_id!, list);
    }
    return (convRows as ConversationRow[]).map((r) => ({ ...toConversation(r), messages: byConv.get(r.id) ?? [] }));
  }

  async purgeOlderThan(before: Date): Promise<{ conversations: number; messages: number }> {
    let messages = 0;
    let conversations = 0;
    for (;;) {
      const [res] = await this.db.execute(`DELETE FROM pod_messages WHERE created_at < ? LIMIT ${BATCH}`, [before]);
      messages += affected(res);
      if (affected(res) < BATCH) break;
    }
    for (;;) {
      const [res] = await this.db.execute(`DELETE FROM pod_conversations WHERE updated_at < ? LIMIT ${BATCH}`, [before]);
      conversations += affected(res);
      if (affected(res) < BATCH) break;
    }
    return { conversations, messages };
  }
}

function affected(res: unknown): number {
  return res && typeof res === "object" && "affectedRows" in res ? Number((res as { affectedRows: number }).affectedRows) : 0;
}

function iso(v: Date | string): string {
  return (v instanceof Date ? v : new Date(v)).toISOString();
}

function toConversation(r: ConversationRow): Conversation {
  return { id: r.id, userId: r.user_id, agentId: r.agent_id, title: r.title, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) };
}

function toMessage(r: MessageRow): StoredMessage {
  return { role: r.role, text: r.text, createdAt: iso(r.created_at) };
}

function clampInt(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(Number.isFinite(n) ? n : min)));
}
