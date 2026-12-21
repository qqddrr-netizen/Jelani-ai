import type { ProviderDef } from "./registry.js";

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export interface ChatMessage { role: "system" | "user" | "assistant"; content: string | ContentPart[] }
export interface RateInfo { remainingTokens: number | null; limitTokens: number | null; remainingRequests: number | null }
export interface ChatResult { content: string; model: string; inputTokens: number | null; outputTokens: number | null; rate?: RateInfo }
export interface ModelInfo { id: string; free?: boolean; vision?: boolean; context?: number }

export type ErrorKind = "AUTH" | "RATE_LIMIT" | "BAD_MODEL" | "UPSTREAM" | "TIMEOUT" | "EMPTY" | "BAD_REQUEST" | "NETWORK";

export class ProviderError extends Error {
  constructor(readonly kind: ErrorKind, readonly status: number | null, message: string) {
    super(message);
    this.name = "ProviderError";
  }
  /** هل يستحق الأمر تجربة مزود آخر؟ */
  get fallbackWorthy(): boolean {
    return this.kind !== "BAD_REQUEST";
  }
}

const TIMEOUT_MS = 60_000;

function scrub(text: string, key: string): string {
  let out = text;
  if (key.length >= 8) out = out.split(key).join("***");
  return out.replace(/\s+/g, " ").slice(0, 240);
}

function classify(status: number, body: string, key: string): ProviderError {
  const detail = scrub(body, key);
  if (status === 401 || status === 403) return new ProviderError("AUTH", status, `رفض المزود المفتاح (${status}).`);
  if (status === 429) return new ProviderError("RATE_LIMIT", status, "تجاوزت حد الطلبات أو الحصة المجانية لدى المزود.");
  if (status === 402) return new ProviderError("AUTH", status, "الرصيد غير كافٍ لدى المزود (402).");
  if (status === 404 || (status === 400 && /model/i.test(detail))) return new ProviderError("BAD_MODEL", status, `النموذج غير متاح لهذا المفتاح: ${detail}`);
  if (status >= 500) return new ProviderError("UPSTREAM", status, `خطأ من المزود (${status}).`);
  return new ProviderError("BAD_REQUEST", status, `طلب مرفوض (${status}): ${detail}`);
}

async function call(url: string, init: RequestInit, key: string): Promise<{ status: number; text: string; headers: Headers }> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { status: response.status, text: await response.text(), headers: response.headers };
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) throw new ProviderError("TIMEOUT", null, "انتهت مهلة المزود.");
    throw new ProviderError("NETWORK", null, `تعذر الوصول إلى المزود: ${scrub(error instanceof Error ? error.message : String(error), key)}`);
  }
}

function parse(text: string): Record<string, unknown> {
  try { const value = JSON.parse(text); return value && typeof value === "object" ? value as Record<string, unknown> : {}; } catch { return {}; }
}

function num(value: string | null): number | null {
  if (value === null || value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** بعض المزودين (Groq وOpenAI وAnthropic…) يرسلون الحصة المتبقية الحقيقية في الهيدرات. */
function parseRate(headers: Headers): RateInfo | undefined {
  const remainingTokens = num(headers.get("x-ratelimit-remaining-tokens") ?? headers.get("anthropic-ratelimit-tokens-remaining"));
  const limitTokens = num(headers.get("x-ratelimit-limit-tokens") ?? headers.get("anthropic-ratelimit-tokens-limit"));
  const remainingRequests = num(headers.get("x-ratelimit-remaining-requests") ?? headers.get("anthropic-ratelimit-requests-remaining"));
  if (remainingTokens === null && limitTokens === null && remainingRequests === null) return undefined;
  return { remainingTokens, limitTokens, remainingRequests };
}

export interface Credentials { apiKey: string; baseUrl: string }

// ---------- OpenAI-compatible
function openaiHeaders(def: ProviderDef, key: string): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" };
  if (def.id === "openrouter") { headers["X-Title"] = "JILANI HUB"; }
  return headers;
}

async function openaiChat(def: ProviderDef, creds: Credentials, input: { model: string; messages: ChatMessage[]; maxTokens: number }): Promise<ChatResult> {
  const url = `${creds.baseUrl}${def.chatPath ?? "/chat/completions"}`;
  const { status, text, headers } = await call(url, { method: "POST", headers: openaiHeaders(def, creds.apiKey), body: JSON.stringify({ model: input.model, messages: input.messages, max_tokens: input.maxTokens, stream: false }) }, creds.apiKey);
  if (status < 200 || status >= 300) throw classify(status, text, creds.apiKey);
  const payload = parse(text);
  const choice = Array.isArray(payload.choices) ? payload.choices[0] as Record<string, unknown> | undefined : undefined;
  const message = choice?.message as Record<string, unknown> | undefined;
  const raw = message?.content;
  const content = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map((part) => (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string" ? (part as Record<string, string>).text : "")).join("") : "";
  if (!content.trim()) throw new ProviderError("EMPTY", status, "رد فارغ من المزود.");
  const usage = (payload.usage ?? {}) as Record<string, unknown>;
  return { content, model: input.model, inputTokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : null, outputTokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : null, rate: parseRate(headers) };
}

async function openaiModels(def: ProviderDef, creds: Credentials): Promise<ModelInfo[]> {
  const { status, text } = await call(`${creds.baseUrl}${def.modelsPath ?? "/models"}`, { headers: openaiHeaders(def, creds.apiKey) }, creds.apiKey);
  if (status < 200 || status >= 300) throw classify(status, text, creds.apiKey);
  const payload = parse(text);
  const list = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : [];
  return list.flatMap((raw): ModelInfo[] => {
    if (!raw || typeof raw !== "object") return [];
    const item = raw as Record<string, unknown>;
    const rawId = typeof item.id === "string" ? item.id : typeof item.name === "string" ? item.name : "";
    if (!rawId) return [];
    const id = rawId.replace(/^models\//, "");
    const info: ModelInfo = { id };
    if (typeof item.context_length === "number") info.context = item.context_length;
    const pricing = item.pricing as Record<string, unknown> | undefined;
    if (pricing && typeof pricing === "object") info.free = (pricing.prompt === "0" || pricing.prompt === 0) && (pricing.completion === "0" || pricing.completion === 0);
    const architecture = item.architecture as Record<string, unknown> | undefined;
    if (architecture && Array.isArray(architecture.input_modalities)) info.vision = architecture.input_modalities.includes("image");
    return [info];
  });
}

function imageBody(def: ProviderDef, prompt: string, model: string): Record<string, unknown> {
  if (def.id === "siliconflow") return { model, prompt, image_size: "1024x1024", batch_size: 1 };
  if (def.id === "xai" || def.id === "gemini") return { model, prompt, n: 1 };
  return { model, prompt, n: 1, size: "1024x1024" };
}

async function openaiImage(def: ProviderDef, creds: Credentials, prompt: string, model: string): Promise<string> {
  const { status, text } = await call(`${creds.baseUrl}/images/generations`, { method: "POST", headers: openaiHeaders(def, creds.apiKey), body: JSON.stringify(imageBody(def, prompt, model)) }, creds.apiKey);
  if (status < 200 || status >= 300) throw classify(status, text, creds.apiKey);
  const payload = parse(text);
  const first = (list: unknown): Record<string, unknown> | null => (Array.isArray(list) && list[0] && typeof list[0] === "object" ? list[0] as Record<string, unknown> : null);
  const item = first(payload.data) ?? first(payload.images);   // SiliconFlow يرجع images[0].url
  if (item && typeof item.url === "string") return item.url;
  if (item && typeof item.b64_json === "string") return `data:image/png;base64,${item.b64_json}`;
  throw new ProviderError("EMPTY", status, "لم يُرجع المزود صورة.");
}

/** Hugging Face Inference: يرجع بايتات الصورة مباشرة. */
async function hfImage(creds: Credentials, prompt: string, model: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`https://router.huggingface.co/hf-inference/models/${model}`, { method: "POST", headers: { Authorization: `Bearer ${creds.apiKey}`, "Content-Type": "application/json", Accept: "image/png" }, body: JSON.stringify({ inputs: prompt }), signal: AbortSignal.timeout(90_000) });
  } catch (error) {
    throw new ProviderError("NETWORK", null, `تعذر الوصول إلى المزود: ${scrub(error instanceof Error ? error.message : String(error), creds.apiKey)}`);
  }
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !type.startsWith("image/")) throw classify(response.status, await response.text().catch(() => ""), creds.apiKey);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) throw new ProviderError("EMPTY", response.status, "لم يُرجع المزود صورة.");
  return `data:${type.split(";")[0]};base64,${bytes.toString("base64")}`;
}

// ---------- Anthropic (native Messages API)
function anthropicHeaders(key: string): Record<string, string> {
  return { "x-api-key": key, "anthropic-version": "2023-06-01", "Content-Type": "application/json" };
}

function toAnthropicContent(content: string | ContentPart[]): unknown {
  if (typeof content === "string") return content;
  return content.map((part) => {
    if (part.type === "text") return { type: "text", text: part.text };
    const match = /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(part.image_url.url);
    if (!match) return { type: "text", text: "[صورة غير مدعومة]" };
    return { type: "image", source: { type: "base64", media_type: match[1], data: match[2] } };
  });
}

async function anthropicChat(creds: Credentials, input: { model: string; messages: ChatMessage[]; maxTokens: number }): Promise<ChatResult> {
  const system = input.messages.filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : "")).join("\n\n");
  const turns = input.messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: toAnthropicContent(m.content) }));
  const body: Record<string, unknown> = { model: input.model, max_tokens: input.maxTokens, messages: turns };
  if (system) body.system = system;
  const { status, text, headers } = await call(`${creds.baseUrl}/messages`, { method: "POST", headers: anthropicHeaders(creds.apiKey), body: JSON.stringify(body) }, creds.apiKey);
  if (status < 200 || status >= 300) throw classify(status, text, creds.apiKey);
  const payload = parse(text);
  const blocks = Array.isArray(payload.content) ? payload.content as Array<Record<string, unknown>> : [];
  const content = blocks.map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : "")).join("");
  if (!content.trim()) throw new ProviderError("EMPTY", status, "رد فارغ من المزود.");
  const usage = (payload.usage ?? {}) as Record<string, unknown>;
  return { content, model: input.model, inputTokens: typeof usage.input_tokens === "number" ? usage.input_tokens : null, outputTokens: typeof usage.output_tokens === "number" ? usage.output_tokens : null, rate: parseRate(headers) };
}

async function anthropicModels(creds: Credentials): Promise<ModelInfo[]> {
  const { status, text } = await call(`${creds.baseUrl}/models?limit=100`, { headers: anthropicHeaders(creds.apiKey) }, creds.apiKey);
  if (status < 200 || status >= 300) throw classify(status, text, creds.apiKey);
  const list = Array.isArray(parse(text).data) ? parse(text).data as Array<Record<string, unknown>> : [];
  return list.flatMap((item) => (typeof item.id === "string" ? [{ id: item.id, vision: true }] : []));
}

// ---------- واجهة موحدة
export function chat(def: ProviderDef, creds: Credentials, input: { model: string; messages: ChatMessage[]; maxTokens?: number }): Promise<ChatResult> {
  const request = { ...input, maxTokens: input.maxTokens ?? 2048 };
  return def.protocol === "anthropic" ? anthropicChat(creds, request) : openaiChat(def, creds, request);
}

export function listModels(def: ProviderDef, creds: Credentials): Promise<ModelInfo[]> {
  if (def.protocol === "anthropic") return anthropicModels(creds);
  if (def.modelsPath === null) return Promise.resolve(def.fallbackModel ? [{ id: def.fallbackModel }] : []);
  return openaiModels(def, creds);
}

export function generateImage(def: ProviderDef, creds: Credentials, prompt: string, model: string): Promise<string> {
  if (def.protocol !== "openai" || !def.images) throw new ProviderError("BAD_REQUEST", null, "هذا المزود لا يدعم توليد الصور هنا.");
  return def.images.kind === "hf" ? hfImage(creds, prompt, model) : openaiImage(def, creds, prompt, model);
}
