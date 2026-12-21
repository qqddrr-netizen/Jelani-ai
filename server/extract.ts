import type { ChatMessage, ContentPart } from "./providers/adapters.js";

/** استخراج جدول من نص/صورة/PDF بالذكاء الاصطناعي. الدقة أولًا: ينسخ ولا يخمّن. */
export const EXTRACT_SYSTEM = [
  "أنت أداة استخراج بيانات جدولية، لا مساعد محادثة.",
  "حوّل المحتوى المرفق إلى جدول واحد وأعد JSON فقط بهذا الشكل بالضبط: {\"headers\":[\"...\"],\"rows\":[[\"...\"]]}",
  "قواعد صارمة:",
  "- انسخ الأرقام والباركود والأسعار حرفيًا كما تظهر، دون تقريب أو تصحيح أو إكمال. لا تحذف الأصفار من بداية الباركود.",
  "- إن لم تكن الخلية واضحة اترك قيمتها نصًا فارغًا \"\" ولا تخمّن.",
  "- كل صف يجب أن يحمل نفس عدد الأعمدة في headers.",
  "- لا تضف صفوف مجاميع أو شرحًا من عندك. لا تكتب أي نص خارج JSON ولا تستخدم علامات ```.",
  "- اجعل الأرقام نصوصًا (بين علامتي تنصيص) إن كانت باركودًا أو كودًا، وأرقامًا عادية إن كانت كميات أو أسعارًا.",
].join("\n");

export function buildExtractMessages(text: string, hint: string, images: Array<{ dataUrl: string }>): ChatMessage[] {
  const parts: ContentPart[] = [{ type: "text", text: `${hint ? `ملاحظة من المستخدم: ${hint}\n\n` : ""}${text ? `النص المصدر:\n${text}` : "المصدر في الصور المرفقة."}` }];
  for (const image of images) parts.push({ type: "image_url", image_url: { url: image.dataUrl } });
  return [{ role: "system", content: EXTRACT_SYSTEM }, { role: "user", content: images.length ? parts : (parts[0] as { text: string }).text }];
}

export interface ParsedTable { headers: string[]; rows: Array<Array<string | number | null>> }

export function parseTableJson(raw: string): ParsedTable | null {
  const cleaned = raw.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("{"); const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let value: unknown;
  try { value = JSON.parse(cleaned.slice(start, end + 1)); } catch { return null; }
  if (!value || typeof value !== "object") return null;
  const { headers, rows } = value as { headers?: unknown; rows?: unknown };
  if (!Array.isArray(headers) || !Array.isArray(rows) || headers.length === 0 || headers.length > 100) return null;
  const heads = headers.map((h) => String(h ?? "").trim());
  const body = rows.slice(0, 5000).filter(Array.isArray).map((row) =>
    heads.map((_, i) => { const cell = (row as unknown[])[i]; return cell === null || cell === undefined || cell === "" ? null : typeof cell === "number" && Number.isFinite(cell) ? cell : String(cell); }));
  return { headers: heads, rows: body };
}
