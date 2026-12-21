import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { ApiError, api } from "../api";
import { buildAttachmentContext, buildImageInputs, readAttachment } from "../lib/file-reader";
import { DEFAULT_KEY_OPTIONS, STATUS, cleanTable, lookupFormulas, reconcile, tableFromRows, type CleanOptions, type CleanReport, type KeyOptions, type ReconcileResult, type Table } from "../lib/sheet-tools";
import { loadSpreadsheet, type RawSheet } from "../lib/table-reader";
import { downloadCsv, downloadXlsx } from "../lib/xlsx";

interface Slot { fileName: string; raw: RawSheet[] | null; sheet: number; headerRow: number; override: Table | null }
const EMPTY: Slot = { fileName: "", raw: null, sheet: 0, headerRow: 1, override: null };

function slotTable(slot: Slot): Table | null {
  if (slot.override) return slot.override;
  const sheet = slot.raw?.[slot.sheet];
  return sheet ? tableFromRows(sheet.aoa, Math.max(0, slot.headerRow - 1)) : null;
}

function Preview({ table, limit = 60 }: { table: Table; limit?: number }) {
  if (table.rows.length === 0) return <p className="muted small">لا توجد صفوف.</p>;
  const statusCol = table.headers.findIndex((h) => h === "حالة المطابقة" || h === "حالة الفرق");
  const cls = (v: unknown) => (v === STATUS.found || v === STATUS.same ? "ok" : v === STATUS.missing || v === STATUS.diff || v === STATUS.emptyKey || v === STATUS.nonNumeric ? "bad" : v === STATUS.dupB ? "warn" : "");
  return (
    <div className="tablewrap">
      <table className="data">
        <thead><tr><th>#</th>{table.headers.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
        <tbody>{table.rows.slice(0, limit).map((row, r) => (
          <tr key={r}><td className="muted">{r + 1}</td>{table.headers.map((_, c) => <td key={c} className={c >= statusCol && statusCol >= 0 ? cls(row[c]) : ""}>{row[c] ?? ""}</td>)}</tr>
        ))}</tbody>
      </table>
      {table.rows.length > limit && <p className="muted small">المعروض أول {limit} صفًا من {table.rows.length}. التصدير يشمل الكل.</p>}
    </div>
  );
}

function SourceCard({ label, slot, onSlot, keyCol, onKey }: { label: string; slot: Slot; onSlot: (s: Slot) => void; keyCol: number; onKey: (n: number) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const table = slotTable(slot);
  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; e.target.value = "";
    if (!file) return;
    setError(null);
    try { const raw = await loadSpreadsheet(file); onSlot({ fileName: file.name, raw, sheet: 0, headerRow: 1, override: null }); onKey(0); }
    catch (err) { setError(err instanceof Error ? err.message : "تعذر قراءة الملف."); }
  }
  return (
    <div className="card">
      <h3>{label}</h3>
      <input ref={ref} hidden type="file" accept=".xlsx,.csv,.tsv,.txt" onChange={pick} />
      <button className="ghost" onClick={() => ref.current?.click()}>📂 اختر ملف (xlsx / csv)</button>
      {slot.fileName && <span className="muted small"> {slot.fileName}</span>}
      {error && <div className="alert error small">{error}</div>}
      {table && (
        <>
          <div className="row wrap" style={{ marginTop: 8 }}>
            {slot.raw && slot.raw.length > 1 && !slot.override && (
              <label>الورقة <select value={slot.sheet} onChange={(e) => onSlot({ ...slot, sheet: Number(e.target.value) })}>{slot.raw.map((s, i) => <option key={i} value={i}>{s.name}</option>)}</select></label>
            )}
            {!slot.override && <label>صف العناوين <input type="number" min={1} max={50} value={slot.headerRow} onChange={(e) => onSlot({ ...slot, headerRow: Math.max(1, Number(e.target.value) || 1) })} style={{ width: 64 }} /></label>}
            <label>عمود المفتاح (باركود/كود) <select value={keyCol} onChange={(e) => onKey(Number(e.target.value))}>{table.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}</select></label>
          </div>
          <p className="muted small">{table.rows.length} صفًا · {table.headers.length} عمودًا{slot.override ? " · (بعد التنظيف/الاستخراج)" : ""}</p>
          <Preview table={table} limit={5} />
        </>
      )}
    </div>
  );
}

const CLEAN_LABELS: Array<[keyof Omit<CleanOptions, "keyColumn">, string]> = [
  ["trimSpaces", "إزالة المسافات الزائدة والمخفية"], ["latinDigits", "تحويل الأرقام العربية ٠١٢ إلى 012"], ["fixBarcodes", "إصلاح عمود المفتاح (6.22E+12 و 123.0 والمسافات)"], ["removeEmptyRows", "حذف الصفوف الفارغة"], ["removeDuplicates", "حذف المكرر حسب المفتاح (يُبقي أول صف)"],
];

export function ExcelPanel() {
  const [a, setA] = useState<Slot>(EMPTY); const [b, setB] = useState<Slot>(EMPTY);
  const [keyA, setKeyA] = useState(0); const [keyB, setKeyB] = useState(0);
  const [append, setAppend] = useState<number[] | null>(null);
  const [keyOpts, setKeyOpts] = useState<KeyOptions>(DEFAULT_KEY_OPTIONS);
  const [compareOn, setCompareOn] = useState(false); const [cmpA, setCmpA] = useState(0); const [cmpB, setCmpB] = useState(0); const [tol, setTol] = useState(0);
  const [result, setResult] = useState<ReconcileResult | null>(null);
  const [tab, setTab] = useState<keyof Pick<ReconcileResult, "merged" | "missingInB" | "missingInA" | "duplicatesA" | "duplicatesB" | "differences">>("merged");
  const [msg, setMsg] = useState<string | null>(null);
  const [clean, setClean] = useState<Omit<CleanOptions, "keyColumn">>({ trimSpaces: true, latinDigits: true, fixBarcodes: true, removeEmptyRows: true, removeDuplicates: false });
  const [report, setReport] = useState<{ which: string; r: CleanReport } | null>(null);
  // استخراج بالذكاء
  const [text, setText] = useState(""); const [hint, setHint] = useState(""); const [busy, setBusy] = useState(false);
  const [extracted, setExtracted] = useState<{ table: Table; provider: string } | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [aiImages, setAiImages] = useState<Array<{ name: string; mimeType: string; dataUrl: string }>>([]);
  const [aiNames, setAiNames] = useState<string[]>([]);
  const aiFile = useRef<HTMLInputElement>(null);

  const tableA = slotTable(a); const tableB = slotTable(b);
  const appendCols = append ?? (tableB ? tableB.headers.map((_, i) => i).filter((i) => i !== keyB) : []);

  const formulas = useMemo(() => (tableA && tableB ? lookupFormulas(tableA, tableB, { keyA, keyB, appendFromB: appendCols, key: keyOpts, compare: compareOn ? { a: cmpA, b: cmpB, tolerance: tol } : undefined }, "Sheet2") : []), [tableA, tableB, keyA, keyB, appendCols, keyOpts, compareOn, cmpA, cmpB, tol]);

  function run() {
    if (!tableA || !tableB) return;
    setMsg(null);
    const r = reconcile(tableA, tableB, { keyA, keyB, appendFromB: appendCols, key: keyOpts, compare: compareOn ? { a: cmpA, b: cmpB, tolerance: Math.max(0, tol) } : undefined });
    setResult(r); setTab("merged");
  }

  function exportAll() {
    if (!result) return;
    const s = result.summary;
    const summary: Table = { headers: ["البند", "العدد"], rows: [["صفوف الملف A", s.rowsA], ["صفوف الملف B", s.rowsB], ["مطابق", s.matched], ["غير موجود في B", s.missingInB], ["غير موجود في A", s.missingInA], ["مكرر في A (صفوف)", s.duplicatesA], ["مكرر في B (صفوف)", s.duplicatesB], ["فروق قيمة", s.differences], ["مفاتيح فارغة في A", s.emptyKeysA], ["مفاتيح فارغة في B", s.emptyKeysB]] };
    const sheets = [{ name: "ملخص", table: summary }, { name: "النتيجة", table: result.merged }];
    (["missingInB", "missingInA", "duplicatesA", "duplicatesB", "differences"] as const).forEach((k) => { if (result[k].rows.length) sheets.push({ name: TAB_NAMES[k], table: result[k] }); });
    downloadXlsx(sheets, "نتيجة المطابقة");
  }

  function cleanSlot(which: "A" | "B") {
    const slot = which === "A" ? a : b; const table = slotTable(slot); if (!table) return;
    const out = cleanTable(table, { ...clean, keyColumn: which === "A" ? keyA : keyB });
    (which === "A" ? setA : setB)({ ...slot, override: out.table });
    setReport({ which, r: out.report }); setResult(null);
  }

  async function pickAi(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []); e.target.value = "";
    if (!files.length) return;
    setExtractError(null);
    const read = await Promise.all(files.map(readAttachment));
    const bad = read.find((r) => r.error); if (bad) setExtractError(`${bad.name}: ${bad.error}`);
    const ok = read.filter((r) => !r.error);
    setAiImages(buildImageInputs(ok)); setAiNames(ok.map((r) => r.name));
    const ctx = buildAttachmentContext(ok); if (ctx) setText((t) => (t ? `${t}\n\n${ctx}` : ctx));
  }

  async function extract() {
    setBusy(true); setExtractError(null); setExtracted(null);
    try {
      const r = await api.extractTable({ text, hint, images: aiImages });
      setExtracted({ table: { headers: r.table.headers, rows: r.table.rows }, provider: r.provider });
    } catch (e) { setExtractError(e instanceof ApiError || e instanceof Error ? e.message : "تعذر الاستخراج."); }
    finally { setBusy(false); }
  }

  const copy = async (t: string) => { try { await navigator.clipboard.writeText(t); setMsg("تم النسخ."); } catch { setMsg("تعذر النسخ تلقائيًا، انسخ يدويًا."); } };
  const useAs = (which: "A" | "B", t: Table) => { (which === "A" ? setA : setB)({ fileName: "نتيجة الاستخراج", raw: null, sheet: 0, headerRow: 1, override: t }); (which === "A" ? setKeyA : setKeyB)(0); setResult(null); };
  const sum = result?.summary;

  return (
    <section className="panel excel">
      <h2>📊 إكسل: مطابقة وتنظيف وتصدير</h2>
      <p className="muted small">المطابقة والتنظيف والتصدير تتم <strong>داخل متصفحك</strong> بلا رفع ولا استهلاك توكن. الذكاء الاصطناعي يُستخدم فقط في «استخراج جدول من صورة/PDF».</p>

      <div className="grid2">
        <SourceCard label="① الملف A (الأساسي)" slot={a} onSlot={(s) => { setA(s); setResult(null); }} keyCol={keyA} onKey={setKeyA} />
        <SourceCard label="② الملف B (للمطابقة معه)" slot={b} onSlot={(s) => { setB(s); setResult(null); setAppend(null); }} keyCol={keyB} onKey={setKeyB} />
      </div>

      {tableA && tableB && (
        <div className="card">
          <h3>③ خيارات المطابقة</h3>
          <div className="row wrap">
            <label><input type="checkbox" checked={keyOpts.ignoreLeadingZeros} onChange={(e) => setKeyOpts({ ...keyOpts, ignoreLeadingZeros: e.target.checked })} /> تجاهل الأصفار في بداية الباركود</label>
            <label><input type="checkbox" checked={keyOpts.ignoreSeparators} onChange={(e) => setKeyOpts({ ...keyOpts, ignoreSeparators: e.target.checked })} /> تجاهل المسافات والشرطات</label>
            <label><input type="checkbox" checked={keyOpts.flexibleText} onChange={(e) => setKeyOpts({ ...keyOpts, flexibleText: e.target.checked })} /> مطابقة نصية مرنة (أ/ا، ة/ه، التشكيل) — للأسماء لا للباركود</label>
          </div>
          <h4>الأعمدة التي تُجلب من B (مثل XLOOKUP)</h4>
          <div className="row wrap">{tableB.headers.map((h, i) => i === keyB ? null : (
            <label key={i}><input type="checkbox" checked={appendCols.includes(i)} onChange={(e) => setAppend(e.target.checked ? [...appendCols, i].sort((x, y) => x - y) : appendCols.filter((x) => x !== i))} /> {h}</label>
          ))}</div>
          <div className="row wrap" style={{ marginTop: 8 }}>
            <label><input type="checkbox" checked={compareOn} onChange={(e) => setCompareOn(e.target.checked)} /> قارن قيمتين (مثل السعر)</label>
            {compareOn && <>
              <label>في A <select value={cmpA} onChange={(e) => setCmpA(Number(e.target.value))}>{tableA.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}</select></label>
              <label>في B <select value={cmpB} onChange={(e) => setCmpB(Number(e.target.value))}>{tableB.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}</select></label>
              <label>سماحية الفرق <input type="number" min={0} step="any" value={tol} onChange={(e) => setTol(Number(e.target.value) || 0)} style={{ width: 80 }} /></label>
            </>}
          </div>
          <div className="row wrap" style={{ marginTop: 10 }}>
            <button className="primary" onClick={run}>▶ نفّذ المطابقة</button>
          </div>
        </div>
      )}

      {tableA && (
        <details className="card">
          <summary>🧹 تنظيف الملفات (قبل المطابقة)</summary>
          <div className="row wrap">{CLEAN_LABELS.map(([k, l]) => <label key={k}><input type="checkbox" checked={clean[k]} onChange={(e) => setClean({ ...clean, [k]: e.target.checked })} /> {l}</label>)}</div>
          <div className="row wrap" style={{ marginTop: 8 }}>
            <button className="ghost" onClick={() => cleanSlot("A")}>نظّف الملف A</button>
            {tableB && <button className="ghost" onClick={() => cleanSlot("B")}>نظّف الملف B</button>}
            {tableA && <button className="ghost" onClick={() => downloadXlsx([{ name: "A", table: tableA }], "الملف A")}>تصدير A</button>}
          </div>
          {report && <div className="alert ok small">تم تنظيف الملف {report.which}: مسافات {report.r.trimmed} · أرقام عربية {report.r.digitsConverted} · باركود مُصلَح {report.r.barcodesFixed} · صفوف فارغة محذوفة {report.r.emptyRemoved} · مكرر محذوف {report.r.duplicatesRemoved}</div>}
        </details>
      )}

      {result && sum && (
        <div className="card">
          <h3>④ النتيجة</h3>
          <div className="stats">
            <div><b>{sum.matched}</b><span>مطابق</span></div>
            <div className={sum.missingInB ? "bad" : ""}><b>{sum.missingInB}</b><span>غير موجود في B</span></div>
            <div className={sum.missingInA ? "bad" : ""}><b>{sum.missingInA}</b><span>غير موجود في A</span></div>
            <div className={sum.duplicatesA + sum.duplicatesB ? "warn" : ""}><b>{sum.duplicatesA}/{sum.duplicatesB}</b><span>مكرر A/B</span></div>
            {compareOn && <div className={sum.differences ? "bad" : ""}><b>{sum.differences}</b><span>فروق</span></div>}
          </div>
          {(sum.emptyKeysA > 0 || sum.emptyKeysB > 0) && <div className="alert warning small">صفوف بمفتاح فارغ: A={sum.emptyKeysA} · B={sum.emptyKeysB} (لا تُطابَق).</div>}
          <div className="row wrap" style={{ margin: "8px 0" }}>
            {(Object.keys(TAB_NAMES) as Array<keyof typeof TAB_NAMES>).map((k) => <button key={k} className={`ghost ${tab === k ? "on" : ""}`} onClick={() => setTab(k)}>{TAB_NAMES[k]} ({result[k].rows.length})</button>)}
          </div>
          <Preview table={result[tab]} />
          <div className="row wrap" style={{ marginTop: 8 }}>
            <button className="primary" onClick={exportAll}>⬇ تصدير كل النتائج (Excel)</button>
            <button className="ghost" onClick={() => downloadXlsx([{ name: TAB_NAMES[tab], table: result[tab] }], TAB_NAMES[tab])}>تصدير هذا التبويب (Excel)</button>
            <button className="ghost" onClick={() => downloadCsv(result[tab], TAB_NAMES[tab])}>CSV</button>
          </div>
          <details style={{ marginTop: 10 }}>
            <summary>المعادلات المكافئة في إكسل (انسخها)</summary>
            <pre className="formulas">{formulas.join("\n")}</pre>
            <button className="ghost" onClick={() => void copy(formulas.join("\n"))}>نسخ المعادلات</button>
          </details>
        </div>
      )}
      {msg && <div className="alert info small">{msg}</div>}

      <div className="card">
        <h3>🤖 استخراج جدول من صورة أو PDF أو نص</h3>
        <p className="muted small">ارفع صورة فاتورة/قائمة أسعار/PDF، أو الصق نصًا، وسيحوّله النموذج المناسب إلى جدول. <strong>راجع الأرقام مع المصدر دائمًا</strong>: النماذج قد تخطئ في القراءة، خصوصًا في الصور.</p>
        <input ref={aiFile} hidden multiple type="file" accept="image/*,.pdf,.docx,.xlsx,.txt,.csv" onChange={pickAi} />
        <div className="row wrap"><button className="ghost" onClick={() => aiFile.current?.click()}>📎 أرفق ملفًا</button>{aiNames.map((n) => <span className="chip" key={n}>{n}</span>)}</div>
        <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="أو الصق النص هنا…" style={{ width: "100%", marginTop: 8 }} />
        <input value={hint} onChange={(e) => setHint(e.target.value)} placeholder="ملاحظة اختيارية (مثال: الأعمدة: الباركود، الصنف، السعر)" style={{ width: "100%", marginTop: 6 }} />
        <div className="row wrap" style={{ marginTop: 8 }}><button className="primary" disabled={busy || (!text.trim() && aiImages.length === 0)} onClick={() => void extract()}>{busy ? "جارٍ الاستخراج…" : "استخرج الجدول"}</button></div>
        {extractError && <div className="alert error small">{extractError}</div>}
        {extracted && (
          <>
            <div className="alert warning small">استُخرج بواسطة {extracted.provider}. راجع الأرقام قبل الاعتماد عليها.</div>
            <Preview table={extracted.table} />
            <div className="row wrap" style={{ marginTop: 8 }}>
              <button className="ghost" onClick={() => useAs("A", extracted.table)}>استخدمه كملف A</button>
              <button className="ghost" onClick={() => useAs("B", extracted.table)}>استخدمه كملف B</button>
              <button className="primary" onClick={() => downloadXlsx([{ name: "المستخرج", table: extracted.table }], "جدول مستخرج")}>⬇ Excel</button>
              <button className="ghost" onClick={() => downloadCsv(extracted.table, "جدول مستخرج")}>CSV</button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

const TAB_NAMES = { merged: "النتيجة", missingInB: "غير موجود في B", missingInA: "غير موجود في A", duplicatesA: "مكرر في A", duplicatesB: "مكرر في B", differences: "فروق" } as const;
