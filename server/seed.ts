import { isMemoryKind, type AppDatabase, type MemoryKind } from "./db.js";

/**
 * بذرة الذاكرة: على الاستضافة المجانية يُمسح القرص عند كل إعادة تشغيل،
 * فنعيد تحميل الذاكرة الأساسية من متغير MEMORY_SEED عند كل إقلاع (دون تكرار).
 * الصيغة: JSON (مصفوفة نصوص أو كائنات {kind,content,project}) أو أسطر نصية، كل سطر ذاكرة.
 */
export function seedMemories(db: AppDatabase, raw: string | undefined): number {
  const text = (raw ?? "").trim();
  if (!text) return 0;
  let items: Array<{ kind: MemoryKind; content: string; project: string }> = [];
  try {
    const data: unknown = JSON.parse(text);
    if (Array.isArray(data)) {
      items = data.flatMap((entry) => {
        if (typeof entry === "string") return [{ kind: "fact" as MemoryKind, content: entry, project: "" }];
        if (entry && typeof entry === "object" && typeof (entry as Record<string, unknown>).content === "string") {
          const e = entry as Record<string, unknown>;
          return [{ kind: isMemoryKind(e.kind) ? e.kind : "fact", content: String(e.content), project: typeof e.project === "string" ? e.project : "" }];
        }
        return [];
      });
    }
  } catch {
    items = text.split(/\r?\n/).map((line) => line.replace(/^[-*•]\s*/, "").trim()).filter(Boolean).map((content) => ({ kind: "fact" as MemoryKind, content, project: "" }));
  }
  let count = 0;
  for (const item of items.slice(0, 100)) {
    if (!item.content.trim()) continue;
    db.addMemory({ kind: item.kind, content: item.content, project: item.project, pinned: true });
    count += 1;
  }
  return count;
}
