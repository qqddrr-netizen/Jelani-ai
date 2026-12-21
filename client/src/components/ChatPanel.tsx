import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { saveAs } from "file-saver";
import type { Message, ProviderView, Attempt, Quota } from "../api";
import { api } from "../api";
import { buildAttachmentContext, buildImageInputs, readAttachment, type ReadAttachment } from "../lib/file-reader";
import { exportConversationXlsx } from "../lib/xlsx";
import { MarkdownMessage } from "./MarkdownMessage";

export interface Selection { providerId: string; model: string }
export interface NoticeInfo { attempts: Attempt[]; providerName: string; tokens?: { input: number; output: number; estimated: boolean }; quota?: Quota }
const fmt = (n: number) => n.toLocaleString("en-US");

interface ChatPanelProps {
  title: string;
  project: string;
  messages: Message[];
  providers: ProviderView[];
  selection: Selection;
  onSelection: (selection: Selection) => void;
  loading: boolean;
  notice: NoticeInfo | null;
  onProject: (project: string) => void;
  onSend: (input: { content: string; context: string; names: string[]; images: Array<{ name: string; mimeType: string; dataUrl: string }> }) => Promise<boolean>;
  onImage: (prompt: string) => Promise<boolean>;
}

function useSpeechInput(onText: (text: string) => void, onStop: () => void) {
  const ref = useRef<SpeechRecognitionLike | null>(null);
  const stopRef = useRef(onStop);
  stopRef.current = onStop;
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor) return;
    const recognition = new Ctor();
    recognition.lang = "ar-SA";
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = (event) => {
      const parts: string[] = [];
      for (let i = event.resultIndex; i < event.results.length; i += 1) if (event.results[i].isFinal) parts.push(event.results[i][0].transcript);
      if (parts.length) onText(parts.join(" "));
    };
    recognition.onend = () => { setRecording(false); stopRef.current(); };
    recognition.onerror = () => { setError("تعذر التقاط الصوت. اسمح بالمايكروفون من المتصفح."); setRecording(false); };
    ref.current = recognition;
    return () => recognition.stop();
  }, [onText]);
  function toggle() {
    if (!ref.current) { setError("الإدخال الصوتي غير مدعوم في هذا المتصفح."); return; }
    setError(null);
    if (recording) ref.current.stop();
    else { try { ref.current.start(); setRecording(true); } catch { setError("تعذر بدء المايكروفون."); } }
  }
  return { recording, error, toggle };
}

function cleanForSpeech(text: string): string {
  return text.replace(/```[\s\S]*?```/g, " (كود مكتوب على الشاشة) ").replace(/!\[[^\]]*\]\([^)]*\)/g, " صورة ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " رابط ").replace(/[#*_`>|~]/g, " ").replace(/\s+/g, " ").trim().slice(0, 2500);
}

function speakText(text: string) {
  if (!("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const chunks = cleanForSpeech(text).match(/[^.!؟?\n،]{1,180}[.!؟?\n،]?/g) ?? [];
  const arabic = window.speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith("ar"));
  for (const chunk of chunks) {
    const u = new SpeechSynthesisUtterance(chunk.trim());
    u.lang = "ar-SA";
    if (arabic) u.voice = arabic;
    window.speechSynthesis.speak(u);
  }
}

export function ChatPanel({ title, project, messages, providers, selection, onSelection, loading, notice, onProject, onSend, onImage }: ChatPanelProps) {
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<ReadAttachment[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [imageMode, setImageMode] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [projectDraft, setProjectDraft] = useState(project);
  const [drive, setDrive] = useState<boolean>(() => { try { return localStorage.getItem("jilani-drive") === "1"; } catch { return false; } });
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const driveRef = useRef(drive);
  driveRef.current = drive;
  const spokenId = useRef<number | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const onText = useMemo(() => (text: string) => setDraft((d) => `${d} ${text}`.trim()), []);
  const formRef = useRef<HTMLFormElement | null>(null);
  const voice = useSpeechInput(onText, () => { if (driveRef.current) setTimeout(() => { if (draftRef.current.trim()) formRef.current?.requestSubmit(); }, 400); });
  const ready = providers.filter((p) => p.configured && p.enabled);
  const hasErrors = attachments.some((a) => a.error);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages, loading]);
  useEffect(() => { setProjectDraft(project); }, [project]);
  useEffect(() => { try { localStorage.setItem("jilani-drive", drive ? "1" : "0"); } catch { /* ignore */ } }, [drive]);
  useEffect(() => {
    const last = messages[messages.length - 1];
    if (spokenId.current === null) { spokenId.current = last?.id ?? 0; return; }
    if (!last || last.id === spokenId.current) return;
    spokenId.current = last.id;
    if (driveRef.current && last.role === "assistant" && last.id > 0) speakText(last.content);
  }, [messages]);
  useEffect(() => {
    if (!areaRef.current) return;
    areaRef.current.style.height = "auto";
    areaRef.current.style.height = `${Math.min(areaRef.current.scrollHeight, 200)}px`;
  }, [draft]);
  useEffect(() => {
    setModels([]);
    if (!selection.providerId) return;
    let cancelled = false;
    api.models(selection.providerId).then((r) => { if (!cancelled) setModels(r.models); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [selection.providerId]);

  async function handleFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length) return;
    setFileError(null);
    const next = await Promise.all(files.map(readAttachment));
    setAttachments((cur) => [...cur, ...next]);
    if (next.some((a) => a.error)) setFileError("بعض الملفات لم تُجهز. أزلها قبل الإرسال.");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const valid = attachments.filter((a) => !a.error);
    const content = draft.trim() || (valid.length ? "حلّل المرفق." : "");
    if (!content || loading || hasErrors) return;
    const snapshot = { draft, attachments };
    setDraft("");
    setAttachments([]);
    const ok = imageMode ? await onImage(content) : await onSend({ content, context: buildAttachmentContext(valid), names: valid.map((a) => a.name), images: buildImageInputs(valid) });
    if (ok) { setImageMode(false); snapshot.attachments.forEach((a) => a.previewUrl && URL.revokeObjectURL(a.previewUrl)); }
    else { setDraft(snapshot.draft); setAttachments(snapshot.attachments); }
  }

  function speak(text: string) {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "ar-SA";
    window.speechSynthesis.speak(u);
  }

  return (
    <section className="chat">
      <header className="chat-top">
        <div className="picker">
          <label>المزود</label>
          <select value={selection.providerId} onChange={(e) => onSelection({ providerId: e.target.value, model: "" })} aria-label="المزود">
            <option value="">تلقائي — الأفضل المتاح (المجاني أولًا)</option>
            {ready.map((p) => <option key={p.id} value={p.id}>{p.name}{p.billing === "paid" ? " 💲" : ""}</option>)}
          </select>
          {selection.providerId && (
            <>
              <input list="model-list" value={selection.model} onChange={(e) => onSelection({ ...selection, model: e.target.value })} placeholder="النموذج (اختياري)" aria-label="النموذج" />
              <datalist id="model-list">{models.map((m) => <option key={m} value={m} />)}</datalist>
            </>
          )}
        </div>
        <div className="project-box">
          <input value={projectDraft} onChange={(e) => setProjectDraft(e.target.value)} onBlur={() => projectDraft !== project && onProject(projectDraft)} placeholder="مشروع (اختياري)" aria-label="المشروع" />
          <button className={`ghost drive ${drive ? "on" : ""}`} type="button" aria-pressed={drive} onClick={() => { const next = !drive; setDrive(next); if (next) { speakText("وضع الصوت شغال. اضغط الميكروفون وتكلم، وسأرد عليك بالصوت."); } else window.speechSynthesis?.cancel(); }}>{drive ? "🔊 وضع الصوت: يعمل" : "🔇 وضع الصوت"}</button>
          {messages.length > 0 && <button className="ghost" type="button" onClick={() => exportConversationXlsx(messages, title)}>XLSX</button>}
        </div>
      </header>

      {ready.length === 0 && <div className="alert warning banner">لا يوجد مزود جاهز بعد. افتح «المزودون» وأضف مفتاحًا مجانيًا (مثل Gemini أو Groq) لتبدأ.</div>}

      <div className="scroll">
        {messages.length === 0 && (
          <div className="empty">
            <div className="brand-mark big">J</div>
            <h2>اسأل أي نموذج من مكان واحد</h2>
            <p>الذاكرة مشتركة بين كل المزودين. اكتب <code>/تذكر …</code> لحفظ معلومة، أو <code>/تفضيل …</code> أو <code>/تعليمات …</code>.</p>
          </div>
        )}
        {messages.map((m) => (
          <article key={m.id} className={`msg ${m.role}`}>
            <div className="avatar">{m.role === "user" ? "أ" : "J"}</div>
            <div className="bubble">
              <div className="meta">{m.role === "user" ? "أنت" : "المساعد"}{m.model && <span>{m.provider} · {m.model}</span>}</div>
              <div className="content">{m.role === "assistant" ? <MarkdownMessage content={m.content} /> : m.content}</div>
              {m.role === "assistant" && (
                <div className="actions">
                  <button type="button" onClick={() => void navigator.clipboard?.writeText(m.content)}>نسخ</button>
                  <button type="button" onClick={() => speak(m.content)} disabled={!("speechSynthesis" in window)}>استماع</button>
                  <button type="button" onClick={() => saveAs(new Blob([m.content], { type: "text/markdown;charset=utf-8" }), `jilani-${m.id}.md`)}>MD</button>
                </div>
              )}
            </div>
          </article>
        ))}
        {loading && <div className="thinking"><span /><span /><span /> جارٍ الاتصال…</div>}
        {notice?.tokens && !loading && (
          <div className="usage-line">
            أجاب <strong>{notice.providerName}</strong> · هذا الرد استهلك {notice.tokens.estimated ? "≈" : ""}{fmt(notice.tokens.input + notice.tokens.output)} توكن
            {notice.quota && notice.quota.limit !== null
              ? <> · اليوم {fmt(notice.quota.usedToday)} من {fmt(notice.quota.limit)} · المتبقي <strong className={notice.quota.status}>{fmt(notice.quota.remaining ?? 0)}</strong>{notice.quota.status === "exhausted" && " (انتهت حصته، التالي سيجيب)"}</>
              : <> · استُهلك اليوم {fmt(notice.quota?.usedToday ?? 0)} (حدّد الحد اليومي في «المزودون» لرؤية المتبقي)</>}
          </div>
        )}
        {notice && notice.attempts.some((a) => !a.ok) && !loading && (
          <div className="notice">تعذّر: {notice.attempts.filter((a) => !a.ok).map((a) => `${a.provider} (${a.error ?? "خطأ"})`).join("، ")} — أُجيب عبر {notice.providerName}.</div>
        )}
        <div ref={endRef} />
      </div>

      {drive && (
        <button type="button" className={`bigmic ${voice.recording ? "rec" : ""}`} onClick={() => { window.speechSynthesis?.cancel(); voice.toggle(); }} disabled={loading}>
          {loading ? "⏳ جارٍ التفكير…" : voice.recording ? "⏹ اضغط لإنهاء الكلام وإرساله" : "🎤 اضغط وتكلّم"}
        </button>
      )}
      <form className="composer" ref={formRef} onSubmit={submit}>
        {attachments.length > 0 && (
          <div className="chips">
            {attachments.map((a) => (
              <span key={a.id} className={`chip ${a.error ? "bad" : ""}`}>{a.name}{a.error ? ` — ${a.error}` : ""}
                <button type="button" aria-label="إزالة" onClick={() => setAttachments((cur) => cur.filter((x) => x.id !== a.id))}>×</button>
              </span>
            ))}
          </div>
        )}
        {(fileError || voice.error) && <div className="alert error small">{fileError ?? voice.error}</div>}
        <textarea ref={areaRef} value={draft} rows={1} disabled={loading} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }}
          placeholder={imageMode ? "صف الصورة المطلوبة…" : "اكتب رسالتك…  (Shift+Enter لسطر جديد)"} aria-label="الرسالة" />
        <div className="composer-row">
          <input ref={fileRef} hidden type="file" multiple accept="image/*,.pdf,.docx,.xlsx,.txt,.md,.csv,.json" onChange={handleFiles} />
          <button type="button" className="icon" onClick={() => fileRef.current?.click()} title="إرفاق ملف أو صورة">📎</button>
          <button type="button" className={`icon ${voice.recording ? "rec" : ""}`} onClick={voice.toggle} title="إملاء صوتي">🎤</button>
          <button type="button" className={`icon ${imageMode ? "on" : ""}`} onClick={() => setImageMode((v) => !v)} title="توليد صورة (OpenAI وGemini وTogether وxAI وغيرهم)">🎨</button>
          <span className="hint">{imageMode ? "وضع توليد الصور" : `PDF · DOCX · XLSX · صور`}</span>
          <button className="send" type="submit" disabled={loading || hasErrors || (!draft.trim() && !attachments.length)} aria-label="إرسال">↑</button>
        </div>
      </form>
    </section>
  );
}
