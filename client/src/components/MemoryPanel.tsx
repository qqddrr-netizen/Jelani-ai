import { useRef, useState } from "react";
import { saveAs } from "file-saver";
import { api, type Memory } from "../api";

const KINDS: Array<[Memory["kind"], string]> = [["instruction", "تعليمات ثابتة"], ["preference", "تفضيلات"], ["fact", "حقائق عنّي"], ["project", "سياق مشروع"]];

export function MemoryPanel({ memories, onChange }: { memories: Memory[]; onChange: (memories: Memory[]) => void }) {
  const [kind, setKind] = useState<Memory["kind"]>("fact");
  const [content, setContent] = useState("");
  const [project, setProject] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  async function add() {
    if (!content.trim()) return;
    try { const r = await api.addMemory({ kind, content, project }); onChange([r.memory, ...memories.filter((m) => m.id !== r.memory.id)]); setContent(""); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : "تعذر الحفظ."); }
  }

  async function togglePin(m: Memory) {
    const r = await api.updateMemory(m.id, { pinned: !m.pinned });
    onChange(memories.map((x) => (x.id === m.id ? r.memory : x)));
  }

  return (
    <section className="panel">
      <h2>الذاكرة الموحدة ({memories.length})</h2>
      <p className="muted">كل ما هنا يُرسل تلقائيًا إلى أي نموذج تتحدث معه، فلا تعيد شرح نفسك لكل أداة. ذاكرة «مشروع» تظهر فقط في محادثات ذلك المشروع.</p>
      <div className="form">
        <select value={kind} onChange={(e) => setKind(e.target.value as Memory["kind"])} aria-label="النوع">{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <input value={project} onChange={(e) => setProject(e.target.value)} placeholder="اسم المشروع (فارغ = عام)" aria-label="المشروع" />
        <textarea value={content} onChange={(e) => setContent(e.target.value)} rows={2} maxLength={1000} placeholder="مثال: أعمل في المبيعات؛ فضّل الردود بصيغ Excel جاهزة" aria-label="النص" />
        <button className="primary" onClick={() => void add()} disabled={!content.trim()}>إضافة</button>
      </div>
      {error && <div className="alert error">{error}</div>}
      {info && <div className="alert ok">{info}</div>}
      <div className="row wrap">
        <button className="secondary small" onClick={async () => saveAs(new Blob([JSON.stringify(await api.exportMemories(), null, 2)], { type: "application/json" }), "jilani-memory.json")}>تصدير JSON</button>
        <button className="secondary small" onClick={() => fileRef.current?.click()}>استيراد JSON</button>
        <input ref={fileRef} hidden type="file" accept="application/json" onChange={async (e) => {
          const file = e.target.files?.[0]; e.target.value = "";
          if (!file) return;
          try { const data = JSON.parse(await file.text()); const r = await api.importMemories(Array.isArray(data) ? data : data.memories ?? []); setInfo(`تم استيراد ${r.imported} عنصرًا.`); onChange((await api.memories()).memories); }
          catch { setError("ملف غير صالح."); }
        }} />
      </div>
      <ul className="memories">
        {memories.length === 0 && <li className="muted">لا توجد ذاكرة بعد. اكتب /تذكر في المحادثة أو أضف من هنا.</li>}
        {memories.map((m) => (
          <li key={m.id}>
            <div><span className="badge">{KINDS.find(([k]) => k === m.kind)?.[1]}</span>{m.project && <span className="badge project">{m.project}</span>}{m.pinned && <span className="badge">📌</span>}</div>
            <p>{m.content}</p>
            <div className="row">
              <button className="ghost small" onClick={() => void togglePin(m)}>{m.pinned ? "إلغاء التثبيت" : "تثبيت"}</button>
              <button className="danger small" onClick={async () => { await api.deleteMemory(m.id); onChange(memories.filter((x) => x.id !== m.id)); }}>حذف</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
