export interface Conversation { id: number; title: string; project: string; createdAt: string; updatedAt: string }
export interface Message { id: number; conversationId: number; role: "user" | "assistant"; content: string; provider: string | null; model: string | null; status: "success" | "error"; errorCode: string | null; createdAt: string }
export interface Memory { id: number; kind: "preference" | "fact" | "project" | "instruction"; content: string; project: string; pinned: boolean; createdAt: string }
export interface Attempt { provider: string; model: string; ok: boolean; error?: string }
export interface ProviderView {
  id: string; name: string; protocol: string; tier: "free" | "freemium" | "paid"; freeNote: string; keyUrl: string;
  vision: boolean; images: boolean; strengths: string[]; configured: boolean; source: "saved" | "env" | null; keyHint: string | null;
  billing: "free" | "paid"; enabled: boolean; defaultModel: string | null; cooldownSeconds: number; baseUrl: string; needsBaseUrl: boolean;
  priority: number; dailyTokenLimit: number | null; dailyRequestLimit: number | null; limitsUrl: string | null; resetNote: string | null; quota: Quota;
}
export interface Quota { usedToday: number; requestsToday: number; requestLimit: number | null; limit: number | null; remaining: number | null; fraction: number | null; status: "ok" | "low" | "exhausted" | "unknown"; reported: { remainingTokens: number | null; limitTokens: number | null; remainingRequests: number | null } | null }
export interface Settings { allowPaid: boolean; paidDailyLimit: number }
export interface SendResult { userMessage: Message; assistantMessage: Message; provider: string; model: string; billing?: string; attempts: Attempt[]; tokens?: { input: number; output: number; estimated: boolean }; quota?: Quota }
export interface ExtractedTable { headers: string[]; rows: Array<Array<string | number | null>> }
export interface UsageRow { provider: string; success: number; errors: number; paid: number; avgLatencyMs: number | null }

export class ApiError extends Error {
  constructor(message: string, readonly code: string, readonly status: number, readonly attempts?: Attempt[]) { super(message); }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-Requested-With": "jilani", ...(init.headers ?? {}) },
  });
  if (response.status === 204) return undefined as T;
  const payload = await response.json().catch(() => ({})) as T & { error?: { code?: string; message?: string }; attempts?: Attempt[] };
  if (!response.ok) throw new ApiError(payload.error?.message || "تعذر إكمال الطلب.", payload.error?.code || "ERROR", response.status, payload.attempts);
  return payload;
}

const body = (value: unknown) => JSON.stringify(value);

export const api = {
  status: () => request<{ authenticated: boolean; configured: boolean }>("/api/auth/status"),
  login: (password: string) => request<{ authenticated: boolean }>("/api/auth/login", { method: "POST", body: body({ password }) }),
  logout: () => request<{ authenticated: boolean }>("/api/auth/logout", { method: "POST", body: "{}" }),
  providers: () => request<{ providers: ProviderView[]; canSaveKeys: boolean; settings: Settings }>("/api/providers"),
  saveProvider: (id: string, patch: Partial<{ apiKey: string; billing: "free" | "paid"; enabled: boolean; defaultModel: string; baseUrl: string; dailyTokenLimit: number | null; dailyRequestLimit: number | null; priority: number }>) => request<{ provider: ProviderView }>(`/api/providers/${id}`, { method: "PUT", body: body(patch) }),
  deleteKey: (id: string) => request<{ provider: ProviderView }>(`/api/providers/${id}/key`, { method: "DELETE" }),
  testProvider: (id: string) => request<{ ok: boolean; model: string | null; latencyMs: number | null; error?: string }>(`/api/providers/${id}/test`, { method: "POST", body: "{}" }),
  models: (id: string) => request<{ models: string[] }>(`/api/providers/${id}/models`),
  saveSettings: (patch: Partial<Settings>) => request<{ settings: Settings }>("/api/settings", { method: "PUT", body: body(patch) }),
  usage: () => request<{ usage: UsageRow[]; paidToday: number }>("/api/usage"),
  conversations: () => request<{ conversations: Conversation[] }>("/api/conversations"),
  createConversation: (project = "") => request<{ conversation: Conversation }>("/api/conversations", { method: "POST", body: body({ project }) }),
  conversation: (id: number) => request<{ conversation: Conversation; messages: Message[] }>(`/api/conversations/${id}`),
  updateConversation: (id: number, patch: Partial<{ title: string; project: string }>) => request<{ conversation: Conversation }>(`/api/conversations/${id}`, { method: "PATCH", body: body(patch) }),
  deleteConversation: (id: number) => request<void>(`/api/conversations/${id}`, { method: "DELETE" }),
  send: (id: number, input: { content: string; context: string; images: Array<{ name: string; mimeType: string; dataUrl: string }>; providerId?: string; model?: string }) => request<SendResult>(`/api/conversations/${id}/messages`, { method: "POST", body: body(input) }),
  image: (id: number, prompt: string) => request<{ assistantMessage: Message }>(`/api/conversations/${id}/images`, { method: "POST", body: body({ prompt }) }),
  extractTable: (input: { text: string; hint: string; images: Array<{ name: string; mimeType: string; dataUrl: string }>; providerId?: string }) => request<{ table: ExtractedTable; provider: string; model: string }>("/api/extract-table", { method: "POST", body: body(input) }),
  memories: () => request<{ memories: Memory[] }>("/api/memories"),
  addMemory: (input: { kind: Memory["kind"]; content: string; project: string }) => request<{ memory: Memory }>("/api/memories", { method: "POST", body: body(input) }),
  updateMemory: (id: number, patch: Partial<Pick<Memory, "pinned" | "content">>) => request<{ memory: Memory }>(`/api/memories/${id}`, { method: "PATCH", body: body(patch) }),
  deleteMemory: (id: number) => request<void>(`/api/memories/${id}`, { method: "DELETE" }),
  exportMemories: () => request<{ memories: unknown[] }>("/api/memories/export"),
  importMemories: (memories: unknown[]) => request<{ imported: number }>("/api/memories/import", { method: "POST", body: body({ memories }) }),
};
