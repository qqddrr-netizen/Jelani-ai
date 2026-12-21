import { useState } from "react";
import { api, type ProviderView, type Settings } from "../api";

type Filter = "all" | "ready" | "free" | "paid";
const TIER_LABEL: Record<ProviderView["tier"], string> = { free: "باقة مجانية", freemium: "مجاني محدود/رصيد", paid: "مدفوع" };

function Card({ p, canSaveKeys, onChange }: { p: ProviderView; canSaveKeys: boolean; onChange: (p: ProviderView) => void }) {
  const [key, setKey] = useState("");
  const [model, setModel] = useState(p.defaultModel ?? "");
  const [base, setBase] = useState(p.baseUrl);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save(patch: Parameters<typeof api.saveProvider>[1]) {
    setBusy(true); setMsg(null);
    try { const r = await api.saveProvider(p.id, patch); onChange(r.provider); setKey(""); setMsg({ ok: true, text: "تم الحفظ." }); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "تعذر الحفظ." }); }
    finally { setBusy(false); }
  }
  async function test() {
    setBusy(true); setMsg(null);
    try {
      const r = await api.testProvider(p.id);
      setMsg(r.ok ? { ok: true, text: `يعمل ✓ ${r.model} · ${r.latencyMs}ms` } : { ok: false, text: r.error ?? "فشل الاختبار." });
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "فشل الاختبار." }); }
    finally { setBusy(false); }
  }

  return (
    <article className={`provider ${p.configured ? "ready" : ""}`}>
      <header>
        <div><strong>{p.name}</strong>
          <span className={`badge ${p.tier}`}>{TIER_LABEL[p.tier]}</span>
          {p.vision && <span className="badge">صور</span>}{p.images && <span className="badge">توليد صور</span>}
        </div>
        <span className={`dot ${p.configured ? (p.enabled ? "on" : "off") : ""}`} title={p.configured ? "مهيأ" : "غير مهيأ"} />
      </header>
      <p className="note">{p.freeNote}</p>
      <div className="row">
        {p.configured
          ? <span className="muted">المفتاح: {p.source === "env" ? "من بيئة الخادم" : `محفوظ ${p.keyHint ?? ""}`}{p.cooldownSeconds > 0 && ` · إيقاف مؤقت ${p.cooldownSeconds}ث`}</span>
          : <a href={p.keyUrl} target="_blank" rel="noopener noreferrer">احصل على مفتاح ↗</a>}
      </div>
      {p.needsBaseUrl && <input placeholder="https://host/v1" value={base} onChange={(e) => setBase(e.target.value)} onBlur={() => base !== p.baseUrl && void save({ baseUrl: base })} aria-label="عنوان القاعدة" />}
      <div className="row">
        <input type="password" autoComplete="off" placeholder={canSaveKeys ? "ألصق مفتاح API هنا" : "الحفظ من الواجهة يتطلب APP_SECRET"} value={key} disabled={!canSaveKeys || busy} onChange={(e) => setKey(e.target.value)} aria-label={`مفتاح ${p.name}`} />
        <button className="primary small" disabled={!key.trim() || busy || !canSaveKeys} onClick={() => void save({ apiKey: key })}>حفظ</button>
      </div>
      {p.configured && (
        <>
          <div className="row wrap">
            <label>الفوترة
              <select value={p.billing} onChange={(e) => void save({ billing: e.target.value as "free" | "paid" })}>
                <option value="free">مجاني (بلا بطاقة)</option>
                <option value="paid">مدفوع (يُحاسَب)</option>
              </select>
            </label>
            <label className="check"><input type="checkbox" checked={p.enabled} onChange={(e) => void save({ enabled: e.target.checked })} /> مفعّل</label>
          </div>
          <div className="row">
            <input placeholder="نموذج افتراضي (اختياري)" value={model} onChange={(e) => setModel(e.target.value)} onBlur={() => model !== (p.defaultModel ?? "") && void save({ defaultModel: model })} aria-label="النموذج الافتراضي" />
          </div>
          <div className="row">
            <button className="secondary small" disabled={busy} onClick={() => void test()}>اختبار الاتصال</button>
            {p.source === "saved" && <button className="danger small" disabled={busy} onClick={async () => { setBusy(true); try { onChange((await api.deleteKey(p.id)).provider); } finally { setBusy(false); } }}>حذف المفتاح</button>}
          </div>
        </>
      )}
      {msg && <div className={`alert small ${msg.ok ? "ok" : "error"}`}>{msg.text}</div>}
    </article>
  );
}

export function ProvidersPanel({ providers, canSaveKeys, settings, onProvider, onSettings }: { providers: ProviderView[]; canSaveKeys: boolean; settings: Settings; onProvider: (p: ProviderView) => void; onSettings: (s: Settings) => void }) {
  const [filter, setFilter] = useState<Filter>("all");
  const shown = [...providers].sort((a, b) => Number(b.configured) - Number(a.configured)).filter((p) => filter === "all" || (filter === "ready" && p.configured) || (filter === "free" && p.tier !== "paid") || (filter === "paid" && p.tier === "paid"));
  const ready = providers.filter((p) => p.configured && p.enabled).length;
  return (
    <section className="panel">
      <h2>المزودون ({ready} جاهز من {providers.length})</h2>
      {!canSaveKeys && <div className="alert warning">لم يُضبط APP_SECRET على الخادم، لذلك لا يمكن حفظ المفاتيح من الواجهة. ضعها كمتغيرات بيئة (مثل GROQ_API_KEY) أو اضبط APP_SECRET.</div>}
      <div className="alert info">
        <label className="check"><input type="checkbox" checked={settings.allowPaid} onChange={async (e) => onSettings((await api.saveSettings({ allowPaid: e.target.checked })).settings)} /> السماح بالمزودين المدفوعين</label>
        {settings.allowPaid && <label>حد الطلبات المدفوعة يوميًا: <input type="number" min={0} max={100000} className="num" defaultValue={settings.paidDailyLimit} onBlur={async (e) => onSettings((await api.saveSettings({ paidDailyLimit: Number(e.target.value) })).settings)} /></label>}
        <small>مغلق افتراضيًا: لن يُرسل أي طلب لمزود مضبوط كـ«مدفوع». التقدير المجاني/المدفوع لكل مفتاح قرارك أنت؛ فعّل الفوترة عند مزود وجب أن تحوّله إلى «مدفوع» هنا.</small>
      </div>
      <div className="tabs">
        {([["all", "الكل"], ["ready", "المهيأ"], ["free", "المجاني"], ["paid", "المدفوع"]] as const).map(([v, l]) => <button key={v} className={filter === v ? "active" : ""} onClick={() => setFilter(v)}>{l}</button>)}
      </div>
      <div className="grid">{shown.map((p) => <Card key={p.id} p={p} canSaveKeys={canSaveKeys} onChange={onProvider} />)}</div>
      <p className="muted small">أدوات مثل Midjourney وSora وRunway وSuno وElevenLabs لا تتيح API عامًا للمحادثة؛ لذلك لا تظهر هنا. العناوين والنماذج لم تُختبر بمفاتيحك بعد، فاستخدم «اختبار الاتصال» لكل مزود.</p>
    </section>
  );
}
