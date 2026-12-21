import type { AppDatabase, Billing, Memory, ProviderRow, Message, Conversation } from "./db.js";
import { appSecret, decryptSecret } from "./crypto.js";
import { PROVIDERS, baseUrlFor, envKeyFor, getProviderDef, type ProviderDef, type TaskKind } from "./providers/registry.js";
import { ProviderError, chat, listModels, type ChatMessage, type ChatResult, type ContentPart, type Credentials, type ModelInfo, type RateInfo } from "./providers/adapters.js";

export interface ResolvedProvider {
  def: ProviderDef;
  creds: Credentials | null;
  source: "saved" | "env" | null;
  billing: Billing;
  enabled: boolean;
  defaultModel: string | null;
  row: ProviderRow | null;
}

export interface Attempt { provider: string; model: string; ok: boolean; error?: string }
export type QuotaStatus = "ok" | "low" | "exhausted" | "unknown";
export interface Quota {
  usedToday: number;
  requestsToday: number;
  requestLimit: number | null;
  limit: number | null;
  remaining: number | null;
  fraction: number | null;
  status: QuotaStatus;
  /** ما يبلّغه المزود نفسه في هيدرات الرد (نافذته الحالية، وقد تكون دقيقة لا يومًا) */
  reported: RateInfo | null;
}
export interface RouteOutcome { result: ChatResult; providerId: string; billing: Billing; attempts: Attempt[]; tokens: { input: number; output: number; estimated: boolean }; quota: Quota }

export class PolicyError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "PolicyError"; }
}

export class AllFailedError extends Error {
  constructor(readonly attempts: Attempt[], readonly last: unknown) {
    super("ALL_PROVIDERS_FAILED");
    this.name = "AllFailedError";
  }
}

const MODEL_CACHE_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;

export class Hub {
  private readonly modelCache = new Map<string, { at: number; models: ModelInfo[] }>();
  private readonly cooldown = new Map<string, number>();
  private rotation = 0;
  private readonly lastRate = new Map<string, { at: number; rate: RateInfo }>();

  constructor(private readonly db: AppDatabase) {}

  // ---------- المزودون والمفاتيح
  resolve(id: string): ResolvedProvider | null {
    const def = getProviderDef(id);
    if (!def) return null;
    const row = this.db.getProviderRow(id);
    let apiKey = "";
    let source: "saved" | "env" | null = null;
    if (row?.apiKeyEnc) {
      const secret = appSecret();
      const plain = secret ? decryptSecret(row.apiKeyEnc, secret) : null;
      if (plain) { apiKey = plain; source = "saved"; }
    }
    if (!apiKey) {
      const fromEnv = envKeyFor(id);
      if (fromEnv) { apiKey = fromEnv; source = "env"; }
    }
    const baseUrl = baseUrlFor(def, row?.baseUrl);
    const usable = Boolean(apiKey && baseUrl);
    return {
      def,
      creds: usable ? { apiKey, baseUrl } : null,
      source: usable ? source : null,
      billing: row?.billing ?? (def.tier === "paid" ? "paid" : "free"),
      enabled: row ? row.enabled : true,
      defaultModel: row?.defaultModel ?? null,
      row,
    };
  }

  all(): ResolvedProvider[] {
    return PROVIDERS.map((def) => this.resolve(def.id)!);
  }

  cooldownLeft(id: string): number {
    return Math.max(0, Math.ceil(((this.cooldown.get(id) ?? 0) - Date.now()) / 1000));
  }

  private setCooldown(id: string, error: ProviderError): void {
    const seconds = error.kind === "RATE_LIMIT" ? 60 : error.kind === "AUTH" ? 600 : error.kind === "BAD_MODEL" ? 120 : 30;
    this.cooldown.set(id, Date.now() + seconds * 1000);
  }

  clearCooldown(id: string): void { this.cooldown.delete(id); }

  // ---------- عدّاد التوكن
  quota(provider: ResolvedProvider): Quota {
    const usedToday = this.db.tokensToday(provider.def.id);
    const requestsToday = this.db.requestsToday(provider.def.id);
    const limit = provider.row?.dailyTokenLimit ?? null;
    const requestLimit = provider.row?.dailyRequestLimit ?? provider.def.defaultDailyRequests ?? null;
    const seen = this.lastRate.get(provider.def.id);
    const reported = seen && Date.now() - seen.at < 24 * 3600_000 ? seen.rate : null;
    const parts: Array<{ remaining: number; total: number }> = [];
    if (limit !== null && limit > 0) parts.push({ remaining: Math.max(0, limit - usedToday), total: limit });
    if (requestLimit !== null && requestLimit > 0) parts.push({ remaining: Math.max(0, requestLimit - requestsToday), total: requestLimit });
    const base = { usedToday, requestsToday, requestLimit, reported };
    if (parts.length === 0) return { ...base, limit: null, remaining: null, fraction: null, status: "unknown" };
    const worst = parts.reduce((a, b) => (a.remaining / a.total <= b.remaining / b.total ? a : b));
    const fraction = worst.remaining / worst.total;
    const tokenRemaining = limit !== null && limit > 0 ? Math.max(0, limit - usedToday) : null;
    return { ...base, limit: limit !== null && limit > 0 ? limit : null, remaining: tokenRemaining, fraction, status: worst.remaining <= 0 ? "exhausted" : fraction < 0.15 ? "low" : "ok" };
  }

  private static estimateTokens(text: string): number {
    return Math.max(1, Math.ceil(text.length / 3));
  }

  private static messagesText(messages: ChatMessage[]): string {
    return messages.map((m) => (typeof m.content === "string" ? m.content : m.content.map((part) => (part.type === "text" ? part.text : "")).join(" "))).join("\n");
  }

  // ---------- النماذج
  async models(provider: ResolvedProvider, force = false): Promise<ModelInfo[]> {
    if (!provider.creds) return [];
    const cached = this.modelCache.get(provider.def.id);
    if (!force && cached && Date.now() - cached.at < MODEL_CACHE_MS) return cached.models;
    try {
      const models = await listModels(provider.def, provider.creds);
      this.modelCache.set(provider.def.id, { at: Date.now(), models });
      return models;
    } catch (error) {
      if (force && error instanceof ProviderError) throw error;
      this.modelCache.set(provider.def.id, { at: Date.now() - MODEL_CACHE_MS + 60_000, models: [] });
      return [];
    }
  }

  private isFreeModel(provider: ResolvedProvider, id: string, models: ModelInfo[]): boolean {
    if (provider.def.id !== "openrouter") return true;
    const info = models.find((model) => model.id === id);
    return id.endsWith(":free") || info?.free === true;
  }

  async pickModel(provider: ResolvedProvider, options: { vision: boolean; explicit?: string }): Promise<string | null> {
    if (options.explicit) return options.explicit;
    const { def } = provider;
    if (provider.defaultModel) return provider.defaultModel;
    const models = await this.models(provider);
    let pool = models.filter((model) => !def.exclude?.test(model.id));
    if (provider.billing === "free" && def.id === "openrouter") pool = pool.filter((model) => this.isFreeModel(provider, model.id, models));
    if (options.vision) pool = pool.filter((model) => model.vision === true || (def.vision && model.vision === undefined));
    for (const pattern of def.prefer) {
      const hit = pool.find((model) => pattern.test(model.id));
      if (hit) return hit.id;
    }
    if (pool[0]) return pool[0].id;
    if (def.id === "openrouter" && provider.billing === "free") return null;
    return def.fallbackModel || null;
  }

  // ---------- السياسة
  checkPolicy(provider: ResolvedProvider): void {
    const settings = this.db.getSettings();
    if (provider.billing === "paid") {
      if (!settings.allowPaid) throw new PolicyError("PAID_BLOCKED", `${provider.def.name} مضبوط كمدفوع، والاستخدام المدفوع غير مفعّل في الإعدادات.`);
      if (this.db.paidRequestsToday() >= settings.paidDailyLimit) throw new PolicyError("PAID_LIMIT", `بلغت الحد اليومي للطلبات المدفوعة (${settings.paidDailyLimit}).`);
    }
  }

  // ---------- التوجيه
  static classify(text: string, hasImages: boolean): TaskKind {
    if (hasImages) return "vision";
    if (text.length > 30_000) return "long";
    if (/```|\bfunction\b|\bclass\b|\bdef\b|\bimport\b|=>|SELECT\s.+\sFROM|كود|برمج|دالة|VBA|ماكرو|formula|معادلة|XLOOKUP|VLOOKUP/i.test(text)) return "code";
    if (text.length < 200) return "fast";
    return "general";
  }

  private candidates(task: TaskKind, hasImages: boolean): ResolvedProvider[] {
    const settings = this.db.getSettings();
    const usable = this.all().filter((p) => p.creds && p.enabled && this.cooldownLeft(p.def.id) === 0)
      .filter((p) => !hasImages || p.def.vision)
      .filter((p) => p.billing === "free" || settings.allowPaid)
      .filter((p) => this.quota(p).status !== "exhausted");
    this.rotation += 1;
    const scored = usable.map((p, index) => {
      const quota = this.quota(p);
      // الأولوية التي حددتها أولًا، ثم الأنسب للمهمة، ثم الأكثر رصيدًا متبقيًا، ثم تدوير لتوزيع الحصص
      const tie = quota.fraction !== null ? (1 - quota.fraction) * 0.04 : ((index + this.rotation) % Math.max(1, usable.length)) * 0.01;
      return { p, score: (p.billing === "free" ? 0 : 100) + (p.row?.priority ?? 50) * 0.05 + (p.def.strengths.includes(task) ? 0 : 10) + tie };
    });
    return scored.sort((a, b) => a.score - b.score).map((entry) => entry.p);
  }

  async send(input: { messages: ChatMessage[]; task: TaskKind; hasImages: boolean; providerId?: string; model?: string; maxTokens?: number }): Promise<RouteOutcome> {
    const attempts: Attempt[] = [];
    let list: ResolvedProvider[];
    if (input.providerId) {
      const chosen = this.resolve(input.providerId);
      if (!chosen) throw new PolicyError("UNKNOWN_PROVIDER", "مزود غير معروف.");
      if (!chosen.creds) throw new PolicyError("NOT_CONFIGURED", `${chosen.def.name} غير مهيأ: أضف المفتاح من لوحة المزودين.`);
      if (!chosen.enabled) throw new PolicyError("DISABLED", `${chosen.def.name} معطّل.`);
      if (input.hasImages && !chosen.def.vision) throw new PolicyError("NO_VISION", `${chosen.def.name} لا يدعم الصور في هذه المنصة.`);
      list = [chosen];
    } else {
      list = this.candidates(input.task, input.hasImages);
      if (list.length === 0) throw new PolicyError("NO_PROVIDER", "لا يوجد مزود جاهز. أضف مفتاح مزود مجاني واحدًا على الأقل من لوحة المزودين (مثل Gemini أو Groq).");
    }
    let lastError: unknown = null;
    let policyBlock: PolicyError | null = null;
    for (const provider of list.slice(0, MAX_ATTEMPTS)) {
      try { this.checkPolicy(provider); } catch (error) {
        if (error instanceof PolicyError) { policyBlock = error; if (input.providerId) throw error; continue; }
        throw error;
      }
      const model = await this.pickModel(provider, { vision: input.hasImages, explicit: input.providerId ? input.model : undefined });
      if (!model) { attempts.push({ provider: provider.def.id, model: "-", ok: false, error: "لا يوجد نموذج مناسب" }); continue; }
      if (provider.billing === "free" && provider.def.id === "openrouter" && !this.isFreeModel(provider, model, await this.models(provider))) {
        throw new PolicyError("PAID_BLOCKED", "هذا النموذج على OpenRouter غير مجاني، والمفتاح مضبوط كمجاني.");
      }
      const started = Date.now();
      try {
        const result = await chat(provider.def, provider.creds!, { model, messages: input.messages, maxTokens: input.maxTokens });
        const estimated = result.inputTokens === null || result.outputTokens === null;
        const inTokens = result.inputTokens ?? Hub.estimateTokens(Hub.messagesText(input.messages));
        const outTokens = result.outputTokens ?? Hub.estimateTokens(result.content);
        this.db.addUsage({ provider: provider.def.id, model, billing: provider.billing, status: "success", inputTokens: inTokens, outputTokens: outTokens, latencyMs: Date.now() - started });
        if (result.rate) {
          this.lastRate.set(provider.def.id, { at: Date.now(), rate: result.rate });
          if (result.rate.remainingTokens === 0 || result.rate.remainingRequests === 0) this.cooldown.set(provider.def.id, Date.now() + 60_000);
        }
        attempts.push({ provider: provider.def.id, model, ok: true });
        return { result, providerId: provider.def.id, billing: provider.billing, attempts, tokens: { input: inTokens, output: outTokens, estimated }, quota: this.quota(provider) };
      } catch (error) {
        lastError = error;
        const kind = error instanceof ProviderError ? error.kind : "NETWORK";
        this.db.addUsage({ provider: provider.def.id, model, billing: provider.billing, status: "error", errorCode: kind, latencyMs: Date.now() - started });
        attempts.push({ provider: provider.def.id, model, ok: false, error: error instanceof Error ? error.message : "خطأ" });
        if (error instanceof ProviderError) {
          this.setCooldown(provider.def.id, error);
          if (!error.fallbackWorthy) break;
        } else throw error;
      }
    }
    if (policyBlock && attempts.length === 0) throw policyBlock;
    throw new AllFailedError(attempts, lastError);
  }

  /** اختبار مزود واحد بطلب صغير (يستهلك طلبًا واحدًا من حصته). */
  async test(id: string): Promise<{ ok: boolean; model: string | null; latencyMs: number | null; error?: string; kind?: string }> {
    const provider = this.resolve(id);
    if (!provider?.creds) return { ok: false, model: null, latencyMs: null, error: "لا يوجد مفتاح." };
    try { this.checkPolicy(provider); } catch (error) {
      if (error instanceof PolicyError) return { ok: false, model: null, latencyMs: null, error: error.message, kind: error.code };
      throw error;
    }
    const model = await this.pickModel(provider, { vision: false });
    if (!model) return { ok: false, model: null, latencyMs: null, error: "لم يُعثر على نموذج مناسب." };
    const started = Date.now();
    try {
      await chat(provider.def, provider.creds, { model, messages: [{ role: "user", content: "قل: تم" }], maxTokens: 16 });
      this.clearCooldown(id);
      this.db.addUsage({ provider: id, model, billing: provider.billing, status: "success", latencyMs: Date.now() - started });
      return { ok: true, model, latencyMs: Date.now() - started };
    } catch (error) {
      const kind = error instanceof ProviderError ? error.kind : "NETWORK";
      this.db.addUsage({ provider: id, model, billing: provider.billing, status: "error", errorCode: kind, latencyMs: Date.now() - started });
      return { ok: false, model, latencyMs: Date.now() - started, error: error instanceof Error ? error.message : "خطأ", kind };
    }
  }
}

// ---------- الذاكرة الموحدة وبناء السياق
const BASE_SYSTEM = "أنت JILANI، مساعد شخصي ذكي. أجب بالعربية الواضحة ما لم يُطلب غير ذلك. كن دقيقًا ومباشرًا، ولا تخمّن الأرقام أو الأسعار أو الأكواد؛ إن كانت المعلومة ناقصة فاسأل أو بيّن الافتراض.";
const KIND_TITLES: Record<string, string> = { instruction: "تعليمات ثابتة", preference: "تفضيلات", project: "سياق المشروع", fact: "حقائق عن المالك" };
const MEMORY_BUDGET = 3500;
const HISTORY_BUDGET = Number(process.env.HISTORY_BUDGET_CHARS ?? 24_000);

export function buildSystemPrompt(memories: Memory[], project: string, droppedSummary: string): string {
  const relevant = memories.filter((m) => m.project === "" || (project !== "" && m.project === project));
  const order = ["instruction", "preference", "fact", "project"];
  const lines: string[] = [];
  let used = 0;
  for (const kind of order) {
    const group = relevant.filter((m) => m.kind === kind);
    if (!group.length) continue;
    const section: string[] = [`## ${KIND_TITLES[kind]}`];
    for (const memory of group) {
      const line = `- ${memory.content}`;
      if (used + line.length > MEMORY_BUDGET) break;
      used += line.length;
      section.push(line);
    }
    if (section.length > 1) lines.push(section.join("\n"));
  }
  const parts = [BASE_SYSTEM];
  if (lines.length) parts.push(`المعلومات التالية محفوظة في ذاكرة المالك وتنطبق على كل المحادثات؛ استخدمها عند الصلة ولا تكررها بلا داعٍ:\n${lines.join("\n\n")}`);
  if (project) parts.push(`المحادثة ضمن المشروع: ${project}`);
  if (droppedSummary) parts.push(`ملخص مقتطف للمحادثة السابقة (حُذفت رسائلها القديمة لضيق السياق):\n${droppedSummary}`);
  return parts.join("\n\n");
}

export function trimHistory(history: Message[], budget = HISTORY_BUDGET): { kept: Message[]; summary: string } {
  const usable = history.filter((m) => m.status === "success" && m.content.trim());
  const kept: Message[] = [];
  let size = 0;
  for (let i = usable.length - 1; i >= 0; i -= 1) {
    size += usable[i].content.length;
    if (size > budget && kept.length > 0) {
      const dropped = usable.slice(0, i + 1).filter((m) => m.role === "user").slice(-12);
      const summary = dropped.map((m) => `- ${m.content.replace(/\s+/g, " ").slice(0, 140)}`).join("\n").slice(0, 1800);
      return { kept, summary };
    }
    kept.unshift(usable[i]);
  }
  return { kept, summary: "" };
}

export function buildMessages(input: { memories: Memory[]; conversation: Conversation; history: Message[]; content: string; context: string; images: Array<{ dataUrl: string }> }): ChatMessage[] {
  const { kept, summary } = trimHistory(input.history);
  const text = input.context ? `${input.content}\n\nمحتوى مرفقات قرأها المالك محليًا:\n${input.context}` : input.content;
  const userContent: string | ContentPart[] = input.images.length
    ? [{ type: "text", text }, ...input.images.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } }))]
    : text;
  return [
    { role: "system", content: buildSystemPrompt(input.memories, input.conversation.project, summary) },
    ...kept.map((m): ChatMessage => ({ role: m.role, content: m.content })),
    { role: "user", content: userContent },
  ];
}

const MEMORY_COMMANDS: Array<{ re: RegExp; kind: Memory["kind"] }> = [
  { re: /^\/(?:تذكر|remember)\s+([\s\S]+)/i, kind: "fact" },
  { re: /^\/(?:تفضيل|prefer)\s+([\s\S]+)/i, kind: "preference" },
  { re: /^\/(?:تعليمات|rule)\s+([\s\S]+)/i, kind: "instruction" },
];

export function parseMemoryCommand(text: string): { kind: Memory["kind"]; content: string } | null {
  for (const { re, kind } of MEMORY_COMMANDS) {
    const match = re.exec(text.trim());
    if (match && match[1].trim()) return { kind, content: match[1].trim().slice(0, 1000) };
  }
  return null;
}
