import type { Express, Request, Response } from "express";
import { AppDatabase, isMemoryKind } from "./db.js";
import { appSecret, encryptSecret } from "./crypto.js";
import { clearSession, createRateLimiter, isAuthenticated, login, ownerConfigured, requireOwner } from "./auth.js";
import { AllFailedError, Hub, PolicyError, buildMessages, parseMemoryCommand } from "./hub.js";
import { PROVIDERS, baseUrlFor, getProviderDef } from "./providers/registry.js";
import { ProviderError, generateImage } from "./providers/adapters.js";
import { buildExtractMessages, parseTableJson } from "./extract.js";

const MAX_MESSAGE = 12_000;
const MAX_CONTEXT = 30_000;
const MAX_IMAGE = 5 * 1024 * 1024;
const MAX_IMAGES_TOTAL = 7 * 1024 * 1024;

function id(value: unknown): number | null {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function fail(res: Response, status: number, code: string, message: string, extra: Record<string, unknown> = {}): void {
  res.status(status).json({ error: { code, message }, ...extra });
}

function parseImages(value: unknown): Array<{ name: string; dataUrl: string }> {
  if (!Array.isArray(value)) return [];
  const out: Array<{ name: string; dataUrl: string }> = [];
  let total = 0;
  for (const raw of value.slice(0, 4)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const dataUrl = typeof item.dataUrl === "string" ? item.dataUrl : "";
    if (!/^data:image\/(jpeg|png|webp|gif);base64,/i.test(dataUrl)) continue;
    if (dataUrl.length > MAX_IMAGE || total + dataUrl.length > MAX_IMAGES_TOTAL) continue;
    total += dataUrl.length;
    out.push({ name: typeof item.name === "string" ? item.name.slice(0, 120) : "صورة", dataUrl });
  }
  return out;
}

export function registerRoutes(app: Express, db: AppDatabase, hub: Hub): void {
  const sendLimiter = createRateLimiter({ name: "send", maxRequests: 40, windowMs: 60_000 });
  const imageLimiter = createRateLimiter({ name: "image", maxRequests: 8, windowMs: 60_000 });
  const testLimiter = createRateLimiter({ name: "test", maxRequests: 20, windowMs: 60_000 });

  // ----- عام
  app.get("/api/health", (_req, res) => { res.json({ ok: true, service: "jilani-hub" }); });
  app.get("/api/auth/status", (req, res) => { res.json({ authenticated: isAuthenticated(req), configured: ownerConfigured() }); });
  app.post("/api/auth/login", (req, res) => {
    const outcome = login(req, res);
    if (!outcome.ok) { fail(res, outcome.status, outcome.code, outcome.message); return; }
    res.json({ authenticated: true });
  });
  app.post("/api/auth/logout", (_req, res) => { clearSession(res); res.json({ authenticated: false }); });

  // كل ما بعد ذلك للمالك فقط
  app.use("/api", requireOwner);

  // ----- المزودون
  const view = (providerId: string) => {
    const p = hub.resolve(providerId)!;
    return {
      id: p.def.id, name: p.def.name, protocol: p.def.protocol, tier: p.def.tier, freeNote: p.def.freeNote, keyUrl: p.def.keyUrl,
      vision: Boolean(p.def.vision), images: Boolean(p.def.images), strengths: p.def.strengths,
      configured: Boolean(p.creds), source: p.source, keyHint: p.row?.keyHint ?? null,
      billing: p.billing, enabled: p.enabled, defaultModel: p.defaultModel, cooldownSeconds: hub.cooldownLeft(p.def.id),
      baseUrl: baseUrlFor(p.def, p.row?.baseUrl), needsBaseUrl: Boolean(p.def.needsBaseUrl),
      priority: p.row?.priority ?? 50, dailyTokenLimit: p.row?.dailyTokenLimit ?? null, dailyRequestLimit: p.row?.dailyRequestLimit ?? p.def.defaultDailyRequests ?? null, limitsUrl: p.def.limitsUrl ?? null, resetNote: p.def.resetNote ?? null, quota: hub.quota(p),
    };
  };

  app.get("/api/providers", (_req, res) => {
    res.json({ providers: PROVIDERS.map((def) => view(def.id)), canSaveKeys: Boolean(appSecret()), settings: db.getSettings() });
  });

  app.put("/api/providers/:id", (req, res) => {
    const def = getProviderDef(String(req.params.id));
    if (!def) { fail(res, 404, "UNKNOWN_PROVIDER", "مزود غير معروف."); return; }
    const body = req.body ?? {};
    const patch: Parameters<AppDatabase["saveProviderRow"]>[1] = {};
    if (typeof body.apiKey === "string" && body.apiKey.trim()) {
      const secret = appSecret();
      if (!secret) { fail(res, 409, "APP_SECRET_MISSING", "لحفظ المفاتيح من الواجهة اضبط APP_SECRET (32 حرفًا على الأقل) في الخادم، أو ضع المفتاح كمتغير بيئة."); return; }
      const key = body.apiKey.trim().slice(0, 500);
      patch.apiKeyEnc = encryptSecret(key, secret);
      patch.keyHint = `…${key.slice(-4)}`;
    }
    if (body.billing === "free" || body.billing === "paid") patch.billing = body.billing;
    if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
    if (typeof body.defaultModel === "string") patch.defaultModel = body.defaultModel.trim().slice(0, 200) || null;
    if (body.dailyTokenLimit === null || body.dailyTokenLimit === 0) patch.dailyTokenLimit = null;
    else if (typeof body.dailyTokenLimit === "number" && Number.isFinite(body.dailyTokenLimit) && body.dailyTokenLimit > 0) patch.dailyTokenLimit = Math.min(Math.floor(body.dailyTokenLimit), 1_000_000_000);
    if (body.dailyRequestLimit === null || body.dailyRequestLimit === 0) patch.dailyRequestLimit = null;
    else if (typeof body.dailyRequestLimit === "number" && Number.isFinite(body.dailyRequestLimit) && body.dailyRequestLimit > 0) patch.dailyRequestLimit = Math.min(Math.floor(body.dailyRequestLimit), 100_000_000);
    if (typeof body.priority === "number" && Number.isFinite(body.priority)) patch.priority = Math.max(1, Math.min(99, Math.floor(body.priority)));
    if (typeof body.baseUrl === "string") {
      const url = body.baseUrl.trim();
      if (url && !/^https?:\/\/[^\s]+$/i.test(url)) { fail(res, 400, "BAD_URL", "عنوان القاعدة غير صالح."); return; }
      patch.baseUrl = url || null;
    }
    if (!db.getProviderRow(def.id) && patch.billing === undefined) patch.billing = def.tier === "paid" ? "paid" : "free";
    db.saveProviderRow(def.id, patch);
    hub.clearCooldown(def.id);
    res.json({ provider: view(def.id) });
  });

  app.delete("/api/providers/:id/key", (req, res) => {
    const def = getProviderDef(String(req.params.id));
    if (!def) { fail(res, 404, "UNKNOWN_PROVIDER", "مزود غير معروف."); return; }
    if (db.getProviderRow(def.id)) db.saveProviderRow(def.id, { apiKeyEnc: null, keyHint: null });
    res.json({ provider: view(def.id) });
  });

  app.post("/api/providers/:id/test", testLimiter, async (req, res) => {
    const def = getProviderDef(String(req.params.id));
    if (!def) { fail(res, 404, "UNKNOWN_PROVIDER", "مزود غير معروف."); return; }
    res.json(await hub.test(def.id));
  });

  app.get("/api/providers/:id/models", testLimiter, async (req, res) => {
    const provider = hub.resolve(String(req.params.id));
    if (!provider) { fail(res, 404, "UNKNOWN_PROVIDER", "مزود غير معروف."); return; }
    if (!provider.creds) { res.json({ models: [] }); return; }
    try {
      const models = await hub.models(provider, true);
      res.json({ models: models.map((m) => m.id).sort().slice(0, 500) });
    } catch (error) {
      fail(res, 502, "MODELS_FAILED", error instanceof ProviderError ? error.message : "تعذر جلب النماذج.");
    }
  });

  app.get("/api/settings", (_req, res) => { res.json({ settings: db.getSettings() }); });
  app.put("/api/settings", (req, res) => {
    const patch: { allowPaid?: boolean; paidDailyLimit?: number } = {};
    if (typeof req.body?.allowPaid === "boolean") patch.allowPaid = req.body.allowPaid;
    if (typeof req.body?.paidDailyLimit === "number" && Number.isFinite(req.body.paidDailyLimit)) patch.paidDailyLimit = req.body.paidDailyLimit;
    res.json({ settings: db.saveSettings(patch) });
  });
  app.get("/api/usage", (_req, res) => { res.json({ usage: db.usageSummary(), paidToday: db.paidRequestsToday() }); });

  // ----- المحادثات
  app.get("/api/conversations", (_req, res) => { res.json({ conversations: db.listConversations() }); });
  app.post("/api/conversations", (req, res) => {
    const project = typeof req.body?.project === "string" ? req.body.project : "";
    res.status(201).json({ conversation: db.createConversation("محادثة جديدة", project) });
  });
  app.get("/api/conversations/:id", (req, res) => {
    const cid = id(req.params.id);
    const conversation = cid ? db.getConversation(cid) : null;
    if (!cid || !conversation) { fail(res, 404, "NOT_FOUND", "المحادثة غير موجودة."); return; }
    res.json({ conversation, messages: db.getMessages(cid) });
  });
  app.patch("/api/conversations/:id", (req, res) => {
    const cid = id(req.params.id);
    if (!cid) { fail(res, 400, "BAD_ID", "معرف غير صالح."); return; }
    const updated = db.updateConversation(cid, { title: typeof req.body?.title === "string" && req.body.title.trim() ? req.body.title.trim() : undefined, project: typeof req.body?.project === "string" ? req.body.project.trim() : undefined });
    if (!updated) { fail(res, 404, "NOT_FOUND", "المحادثة غير موجودة."); return; }
    res.json({ conversation: updated });
  });
  app.delete("/api/conversations/:id", (req, res) => {
    const cid = id(req.params.id);
    if (!cid || !db.deleteConversation(cid)) { fail(res, 404, "NOT_FOUND", "المحادثة غير موجودة."); return; }
    res.status(204).end();
  });

  app.post("/api/conversations/:id/messages", sendLimiter, async (req: Request, res: Response) => {
    const cid = id(req.params.id);
    const conversation = cid ? db.getConversation(cid) : null;
    if (!cid || !conversation) { fail(res, 404, "NOT_FOUND", "المحادثة غير موجودة."); return; }
    const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    const images = parseImages(req.body?.images);
    const context = typeof req.body?.context === "string" ? req.body.context.trim() : "";
    if (!content && images.length === 0) { fail(res, 400, "MESSAGE_REQUIRED", "اكتب رسالة أو أرفق صورة."); return; }
    if (content.length > MAX_MESSAGE) { fail(res, 413, "MESSAGE_TOO_LONG", "الرسالة أطول من الحد المسموح."); return; }
    if (context.length > MAX_CONTEXT) { fail(res, 413, "CONTEXT_TOO_LONG", "سياق الملفات أطول من الحد المسموح."); return; }
    const text = content || "حلّل الصورة المرفقة.";

    // أوامر الذاكرة تُنفَّذ محليًا دون استدعاء أي نموذج
    const command = parseMemoryCommand(text);
    if (command) {
      const memory = db.addMemory({ kind: command.kind, content: command.content, project: conversation.project });
      const userMessage = db.addMessage({ conversationId: cid, role: "user", content: text });
      const assistantMessage = db.addMessage({ conversationId: cid, role: "assistant", content: `تم الحفظ في الذاكرة الموحدة (#${memory.id}): ${memory.content}\nسيراه كل نموذج تتحدث معه من الآن.`, provider: "memory", model: "local" });
      res.json({ userMessage, assistantMessage, provider: "memory", model: "local", attempts: [], memorySaved: memory });
      return;
    }

    const providerId = typeof req.body?.providerId === "string" && req.body.providerId ? req.body.providerId : undefined;
    const model = typeof req.body?.model === "string" && req.body.model ? req.body.model : undefined;
    try {
      const messages = buildMessages({ memories: db.listMemories(), conversation, history: db.getMessages(cid), content: text, context, images });
      const outcome = await hub.send({ messages, task: Hub.classify(`${text}\n${context}`, images.length > 0), hasImages: images.length > 0, providerId, model });
      const userMessage = db.addMessage({ conversationId: cid, role: "user", content: text });
      const assistantMessage = db.addMessage({ conversationId: cid, role: "assistant", content: outcome.result.content, provider: outcome.providerId, model: outcome.result.model });
      if (conversation.title === "محادثة جديدة") db.updateConversation(cid, { title: text.replace(/\s+/g, " ").slice(0, 60) });
      res.json({ userMessage, assistantMessage, provider: outcome.providerId, model: outcome.result.model, billing: outcome.billing, attempts: outcome.attempts, tokens: outcome.tokens, quota: outcome.quota });
    } catch (error) {
      if (error instanceof PolicyError) { fail(res, 412, error.code, error.message); return; }
      if (error instanceof AllFailedError) { fail(res, 502, "ALL_PROVIDERS_FAILED", "فشلت كل المزودين المتاحين. راجع التفاصيل.", { attempts: error.attempts }); return; }
      fail(res, 500, "INTERNAL", "خطأ داخلي.");
    }
  });

  app.post("/api/conversations/:id/images", imageLimiter, async (req, res) => {
    const cid = id(req.params.id);
    if (!cid || !db.getConversation(cid)) { fail(res, 404, "NOT_FOUND", "المحادثة غير موجودة."); return; }
    const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim().slice(0, 2000) : "";
    if (!prompt) { fail(res, 400, "PROMPT_REQUIRED", "اكتب وصف الصورة."); return; }
    const requested = typeof req.body?.providerId === "string" ? req.body.providerId : "";
    const pool = hub.all().filter((p) => p.creds && p.enabled && p.def.images && (!requested || p.def.id === requested))
      .sort((a, b) => Number(b.billing === "free") - Number(a.billing === "free"));
    if (pool.length === 0) { fail(res, 412, "NO_IMAGE_PROVIDER", "لا يوجد مزود صور مهيأ. أضف مفتاح أحد مزودي الصور (OpenAI أو Gemini أو Together أو xAI أو DeepInfra أو Nebius أو SiliconFlow أو Hugging Face)."); return; }
    let blocked: PolicyError | null = null;
    for (const provider of pool) {
      try { hub.checkPolicy(provider); } catch (error) { if (error instanceof PolicyError) { blocked = error; continue; } throw error; }
      const model = provider.def.images!.model;
      const started = Date.now();
      try {
        const url = await generateImage(provider.def, provider.creds!, prompt, model);
        if (url.length > 8 * 1024 * 1024) { fail(res, 502, "IMAGE_TOO_LARGE", "الصورة الناتجة كبيرة جدًا."); return; }
        db.addUsage({ provider: provider.def.id, model, billing: provider.billing, status: "success", latencyMs: Date.now() - started });
        db.addMessage({ conversationId: cid, role: "user", content: `🎨 ${prompt}` });
        const assistantMessage = db.addMessage({ conversationId: cid, role: "assistant", content: `![الصورة الناتجة](${url})`, provider: provider.def.id, model });
        res.json({ assistantMessage, provider: provider.def.id, model });
        return;
      } catch (error) {
        db.addUsage({ provider: provider.def.id, model, billing: provider.billing, status: "error", errorCode: error instanceof ProviderError ? error.kind : "NETWORK", latencyMs: Date.now() - started });
        if (!(error instanceof ProviderError)) throw error;
        if (pool.length === 1) { fail(res, 502, "IMAGE_FAILED", error.message); return; }
      }
    }
    if (blocked) { fail(res, 412, blocked.code, blocked.message); return; }
    fail(res, 502, "IMAGE_FAILED", "فشل توليد الصورة عند كل المزودين.");
  });

  // ----- استخراج جدول بالذكاء الاصطناعي (نص/صورة/PDF → جدول)
  const extractLimiter = createRateLimiter({ name: "extract", maxRequests: 10, windowMs: 60_000 });
  app.post("/api/extract-table", extractLimiter, async (req, res) => {
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    const hint = typeof req.body?.hint === "string" ? req.body.hint.trim().slice(0, 500) : "";
    const images = parseImages(req.body?.images);
    if (!text && images.length === 0) { fail(res, 400, "SOURCE_REQUIRED", "ارفع صورة أو PDF أو الصق النص المراد تحويله."); return; }
    if (text.length > MAX_CONTEXT) { fail(res, 413, "TEXT_TOO_LONG", "النص أطول من الحد المسموح. قسّمه على دفعات."); return; }
    const providerId = typeof req.body?.providerId === "string" && req.body.providerId ? req.body.providerId : undefined;
    try {
      const outcome = await hub.send({ messages: buildExtractMessages(text, hint, images), task: images.length ? "vision" : "long", hasImages: images.length > 0, providerId, maxTokens: 6000 });
      const table = parseTableJson(outcome.result.content);
      if (!table) { fail(res, 422, "PARSE_FAILED", "لم يرجع النموذج جدولًا مفهومًا. جرّب أداة أخرى من القائمة أو قسّم المصدر.", { provider: outcome.providerId }); return; }
      res.json({ table, provider: outcome.providerId, model: outcome.result.model, tokens: outcome.tokens, quota: outcome.quota });
    } catch (error) {
      if (error instanceof PolicyError) { fail(res, 412, error.code, error.message); return; }
      if (error instanceof AllFailedError) { fail(res, 502, "ALL_PROVIDERS_FAILED", "فشلت كل المزودين المتاحين.", { attempts: error.attempts }); return; }
      fail(res, 500, "INTERNAL", "خطأ داخلي.");
    }
  });

  // ----- الذاكرة الموحدة
  app.get("/api/memories", (_req, res) => { res.json({ memories: db.listMemories() }); });
  app.post("/api/memories", (req, res) => {
    const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    if (!content) { fail(res, 400, "CONTENT_REQUIRED", "اكتب نص الذاكرة."); return; }
    const kind = isMemoryKind(req.body?.kind) ? req.body.kind : "fact";
    res.status(201).json({ memory: db.addMemory({ kind, content, project: typeof req.body?.project === "string" ? req.body.project.trim() : "", pinned: req.body?.pinned === true }) });
  });
  app.patch("/api/memories/:id", (req, res) => {
    const mid = id(req.params.id);
    const updated = mid ? db.updateMemory(mid, {
      content: typeof req.body?.content === "string" && req.body.content.trim() ? req.body.content : undefined,
      pinned: typeof req.body?.pinned === "boolean" ? req.body.pinned : undefined,
      kind: isMemoryKind(req.body?.kind) ? req.body.kind : undefined,
      project: typeof req.body?.project === "string" ? req.body.project : undefined,
    }) : null;
    if (!updated) { fail(res, 404, "NOT_FOUND", "الذاكرة غير موجودة."); return; }
    res.json({ memory: updated });
  });
  app.delete("/api/memories/:id", (req, res) => {
    const mid = id(req.params.id);
    if (!mid || !db.deleteMemory(mid)) { fail(res, 404, "NOT_FOUND", "الذاكرة غير موجودة."); return; }
    res.status(204).end();
  });
  app.get("/api/memories/export", (_req, res) => {
    res.setHeader("Content-Disposition", 'attachment; filename="jilani-memory.json"');
    res.json({ version: 1, exportedAt: new Date().toISOString(), memories: db.listMemories().map(({ kind, content, project, pinned }) => ({ kind, content, project, pinned })) });
  });
  app.post("/api/memories/import", (req, res) => {
    const list = Array.isArray(req.body?.memories) ? req.body.memories.slice(0, 500) : [];
    let imported = 0;
    for (const raw of list) {
      if (!raw || typeof raw !== "object" || typeof raw.content !== "string" || !raw.content.trim()) continue;
      db.addMemory({ kind: isMemoryKind(raw.kind) ? raw.kind : "fact", content: raw.content, project: typeof raw.project === "string" ? raw.project : "", pinned: raw.pinned === true });
      imported += 1;
    }
    res.json({ imported });
  });
}
