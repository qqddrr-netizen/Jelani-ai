import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export type Role = "user" | "assistant";
export type MemoryKind = "preference" | "fact" | "project" | "instruction";
export type Billing = "free" | "paid";

export interface Conversation { id: number; title: string; project: string; createdAt: string; updatedAt: string }
export interface Message { id: number; conversationId: number; role: Role; content: string; provider: string | null; model: string | null; status: "success" | "error"; errorCode: string | null; createdAt: string }
export interface Memory { id: number; kind: MemoryKind; content: string; project: string; pinned: boolean; createdAt: string }
export interface ProviderRow { providerId: string; apiKeyEnc: string | null; keyHint: string | null; billing: Billing; enabled: boolean; defaultModel: string | null; baseUrl: string | null; dailyTokenLimit: number | null; dailyRequestLimit: number | null; priority: number }
export interface Settings { allowPaid: boolean; paidDailyLimit: number }

const MEMORY_KINDS: MemoryKind[] = ["preference", "fact", "project", "instruction"];
export const isMemoryKind = (value: unknown): value is MemoryKind => typeof value === "string" && (MEMORY_KINDS as string[]).includes(value);

type Row = Record<string, unknown>;

export class AppDatabase {
  private readonly db: DatabaseSync;

  constructor(filename = process.env.DATABASE_PATH ?? "./data/hub.sqlite") {
    if (filename !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        project TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user','assistant')),
        content TEXT NOT NULL,
        provider TEXT, model TEXT,
        status TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success','error')),
        error_code TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        project TEXT NOT NULL DEFAULT '',
        pinned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS provider_settings (
        provider_id TEXT PRIMARY KEY,
        api_key_enc TEXT, key_hint TEXT,
        billing TEXT NOT NULL DEFAULT 'free' CHECK (billing IN ('free','paid')),
        enabled INTEGER NOT NULL DEFAULT 1,
        default_model TEXT, base_url TEXT,
        daily_token_limit INTEGER, daily_request_limit INTEGER, priority INTEGER NOT NULL DEFAULT 50,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL, model TEXT, billing TEXT NOT NULL DEFAULT 'free',
        status TEXT NOT NULL, error_code TEXT,
        input_tokens INTEGER, output_tokens INTEGER, latency_ms INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    this.addColumnIfMissing("provider_settings", "daily_token_limit", "daily_token_limit INTEGER");
    this.addColumnIfMissing("provider_settings", "daily_request_limit", "daily_request_limit INTEGER");
    this.addColumnIfMissing("provider_settings", "priority", "priority INTEGER NOT NULL DEFAULT 50");
  }

  private addColumnIfMissing(table: string, column: string, ddl: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try { const result = fn(); this.db.exec("COMMIT"); return result; } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  // ---- conversations
  private conv(row: Row): Conversation {
    return { id: Number(row.id), title: String(row.title), project: String(row.project), createdAt: String(row.created_at), updatedAt: String(row.updated_at) };
  }
  listConversations(): Conversation[] {
    return (this.db.prepare("SELECT * FROM conversations ORDER BY updated_at DESC, id DESC").all() as Row[]).map((row) => this.conv(row));
  }
  createConversation(title = "محادثة جديدة", project = ""): Conversation {
    const result = this.db.prepare("INSERT INTO conversations (title, project) VALUES (?, ?)").run(title.slice(0, 120), project.slice(0, 80));
    return this.getConversation(Number(result.lastInsertRowid))!;
  }
  getConversation(id: number): Conversation | null {
    const row = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as Row | undefined;
    return row ? this.conv(row) : null;
  }
  updateConversation(id: number, patch: { title?: string; project?: string }): Conversation | null {
    const current = this.getConversation(id);
    if (!current) return null;
    this.db.prepare("UPDATE conversations SET title = ?, project = ?, updated_at = datetime('now') WHERE id = ?")
      .run((patch.title ?? current.title).slice(0, 120), (patch.project ?? current.project).slice(0, 80), id);
    return this.getConversation(id);
  }
  deleteConversation(id: number): boolean {
    return this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id).changes > 0;
  }

  // ---- messages
  private msg(row: Row): Message {
    return { id: Number(row.id), conversationId: Number(row.conversation_id), role: row.role as Role, content: String(row.content), provider: (row.provider as string) ?? null, model: (row.model as string) ?? null, status: row.status as "success" | "error", errorCode: (row.error_code as string) ?? null, createdAt: String(row.created_at) };
  }
  getMessages(conversationId: number): Message[] {
    return (this.db.prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC").all(conversationId) as Row[]).map((row) => this.msg(row));
  }
  addMessage(input: { conversationId: number; role: Role; content: string; provider?: string | null; model?: string | null; status?: "success" | "error"; errorCode?: string | null }): Message {
    const id = this.tx(() => {
      const result = this.db.prepare("INSERT INTO messages (conversation_id, role, content, provider, model, status, error_code) VALUES (?,?,?,?,?,?,?)")
        .run(input.conversationId, input.role, input.content, input.provider ?? null, input.model ?? null, input.status ?? "success", input.errorCode ?? null);
      this.db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(input.conversationId);
      return Number(result.lastInsertRowid);
    });
    return this.msg(this.db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as Row);
  }
  deleteMessage(id: number): void {
    this.db.prepare("DELETE FROM messages WHERE id = ?").run(id);
  }

  // ---- memories
  private mem(row: Row): Memory {
    return { id: Number(row.id), kind: row.kind as MemoryKind, content: String(row.content), project: String(row.project), pinned: Number(row.pinned) === 1, createdAt: String(row.created_at) };
  }
  listMemories(): Memory[] {
    return (this.db.prepare("SELECT * FROM memories ORDER BY pinned DESC, id DESC").all() as Row[]).map((row) => this.mem(row));
  }
  addMemory(input: { kind: MemoryKind; content: string; project?: string; pinned?: boolean }): Memory {
    const content = input.content.trim().slice(0, 1000);
    const project = (input.project ?? "").slice(0, 80);
    const existing = this.db.prepare("SELECT * FROM memories WHERE content = ? AND project = ?").get(content, project) as Row | undefined;
    if (existing) return this.mem(existing);
    const result = this.db.prepare("INSERT INTO memories (kind, content, project, pinned) VALUES (?,?,?,?)").run(input.kind, content, project, input.pinned ? 1 : 0);
    return this.mem(this.db.prepare("SELECT * FROM memories WHERE id = ?").get(Number(result.lastInsertRowid)) as Row);
  }
  updateMemory(id: number, patch: { content?: string; pinned?: boolean; kind?: MemoryKind; project?: string }): Memory | null {
    const row = this.db.prepare("SELECT * FROM memories WHERE id = ?").get(id) as Row | undefined;
    if (!row) return null;
    const current = this.mem(row);
    this.db.prepare("UPDATE memories SET content = ?, pinned = ?, kind = ?, project = ? WHERE id = ?")
      .run((patch.content ?? current.content).trim().slice(0, 1000), (patch.pinned ?? current.pinned) ? 1 : 0, patch.kind ?? current.kind, (patch.project ?? current.project).slice(0, 80), id);
    return this.mem(this.db.prepare("SELECT * FROM memories WHERE id = ?").get(id) as Row);
  }
  deleteMemory(id: number): boolean {
    return this.db.prepare("DELETE FROM memories WHERE id = ?").run(id).changes > 0;
  }

  // ---- providers
  private prov(row: Row): ProviderRow {
    return { providerId: String(row.provider_id), apiKeyEnc: (row.api_key_enc as string) ?? null, keyHint: (row.key_hint as string) ?? null, billing: row.billing as Billing, enabled: Number(row.enabled) === 1, defaultModel: (row.default_model as string) ?? null, baseUrl: (row.base_url as string) ?? null, dailyTokenLimit: row.daily_token_limit == null ? null : Number(row.daily_token_limit), dailyRequestLimit: row.daily_request_limit == null ? null : Number(row.daily_request_limit), priority: row.priority == null ? 50 : Number(row.priority) };
  }
  getProviderRow(id: string): ProviderRow | null {
    const row = this.db.prepare("SELECT * FROM provider_settings WHERE provider_id = ?").get(id) as Row | undefined;
    return row ? this.prov(row) : null;
  }
  listProviderRows(): ProviderRow[] {
    return (this.db.prepare("SELECT * FROM provider_settings").all() as Row[]).map((row) => this.prov(row));
  }
  saveProviderRow(id: string, patch: Partial<Omit<ProviderRow, "providerId">>): ProviderRow {
    const current = this.getProviderRow(id) ?? { providerId: id, apiKeyEnc: null, keyHint: null, billing: "free" as Billing, enabled: true, defaultModel: null, baseUrl: null, dailyTokenLimit: null, dailyRequestLimit: null, priority: 50 };
    const next = { ...current, ...patch };
    this.db.prepare(`INSERT INTO provider_settings (provider_id, api_key_enc, key_hint, billing, enabled, default_model, base_url, daily_token_limit, daily_request_limit, priority, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?, datetime('now'))
      ON CONFLICT(provider_id) DO UPDATE SET api_key_enc=excluded.api_key_enc, key_hint=excluded.key_hint, billing=excluded.billing, enabled=excluded.enabled, default_model=excluded.default_model, base_url=excluded.base_url, daily_token_limit=excluded.daily_token_limit, daily_request_limit=excluded.daily_request_limit, priority=excluded.priority, updated_at=datetime('now')`)
      .run(id, next.apiKeyEnc, next.keyHint, next.billing, next.enabled ? 1 : 0, next.defaultModel, next.baseUrl, next.dailyTokenLimit, next.dailyRequestLimit, next.priority);
    return this.getProviderRow(id)!;
  }

  // ---- settings
  getSettings(): Settings {
    const rows = this.db.prepare("SELECT key, value FROM settings").all() as Array<{ key: string; value: string }>;
    const map = new Map(rows.map((row) => [row.key, row.value]));
    const limit = Number(map.get("paidDailyLimit") ?? 100);
    return { allowPaid: map.get("allowPaid") === "true", paidDailyLimit: Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : 100 };
  }
  saveSettings(patch: Partial<Settings>): Settings {
    const upsert = this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    if (patch.allowPaid !== undefined) upsert.run("allowPaid", String(Boolean(patch.allowPaid)));
    if (patch.paidDailyLimit !== undefined) upsert.run("paidDailyLimit", String(Math.max(0, Math.min(100000, Math.floor(patch.paidDailyLimit)))));
    return this.getSettings();
  }

  // ---- usage
  addUsage(input: { provider: string; model: string | null; billing: Billing; status: "success" | "error"; errorCode?: string | null; inputTokens?: number | null; outputTokens?: number | null; latencyMs?: number | null }): void {
    this.db.prepare("INSERT INTO usage (provider, model, billing, status, error_code, input_tokens, output_tokens, latency_ms) VALUES (?,?,?,?,?,?,?,?)")
      .run(input.provider, input.model, input.billing, input.status, input.errorCode ?? null, input.inputTokens ?? null, input.outputTokens ?? null, input.latencyMs ?? null);
  }
  tokensToday(provider: string): number {
    const row = this.db.prepare("SELECT COALESCE(SUM(COALESCE(input_tokens,0) + COALESCE(output_tokens,0)),0) AS n FROM usage WHERE provider = ? AND status = 'success' AND date(created_at) = date('now')").get(provider) as { n: number };
    return Number(row.n);
  }
  requestsToday(provider: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM usage WHERE provider = ? AND status = 'success' AND date(created_at) = date('now')").get(provider) as { n: number };
    return Number(row.n);
  }
  paidRequestsToday(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM usage WHERE billing = 'paid' AND status = 'success' AND date(created_at) = date('now')").get() as { n: number };
    return Number(row.n);
  }
  usageSummary(): Array<{ provider: string; success: number; errors: number; paid: number; avgLatencyMs: number | null }> {
    return (this.db.prepare(`SELECT provider, SUM(status='success') AS success, SUM(status='error') AS errors, SUM(billing='paid' AND status='success') AS paid, AVG(latency_ms) AS avg_latency FROM usage GROUP BY provider ORDER BY success DESC`).all() as Row[])
      .map((row) => ({ provider: String(row.provider), success: Number(row.success), errors: Number(row.errors), paid: Number(row.paid), avgLatencyMs: row.avg_latency == null ? null : Math.round(Number(row.avg_latency)) }));
  }

  close(): void { this.db.close(); }
}
