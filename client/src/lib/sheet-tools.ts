/**
 * أدوات الجداول: مطابقة (XLOOKUP)، تنظيف، CSV. دوال نقية بلا اعتماد على المتصفح لتسهيل الاختبار.
 * الدقة أهم من الذكاء هنا: لا تخمين، وكل صف يحمل حالته الصريحة.
 */

export type Cell = string | number | null;
export interface Table { headers: string[]; rows: Cell[][] }

export function colLetter(index: number): string {
  let n = index; let out = "";
  do { out = String.fromCharCode(65 + (n % 26)) + out; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return out;
}

const DIGITS_AR = "٠١٢٣٤٥٦٧٨٩";
const DIGITS_FA = "۰۱۲۳۴۵۶۷۸۹";
export function toLatinDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (ch) => { const a = DIGITS_AR.indexOf(ch); return String(a >= 0 ? a : DIGITS_FA.indexOf(ch)); });
}

/** خلية → نص آمن (تواريخ وقيم منطقية وأعداد). */
export function cellToText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString().slice(0, 10);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return String(value);
}

export function cellValue(value: unknown): Cell {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return cellToText(value);
}

export interface KeyOptions {
  /** تجاهل الأصفار في بداية المفاتيح الرقمية (EAN-13 مقابل UPC-A) */
  ignoreLeadingZeros: boolean;
  /** تجاهل المسافات والشرطات والنقاط داخل المفتاح */
  ignoreSeparators: boolean;
  /** مطابقة نصية مرنة: حروف عربية متقاربة، تشكيل، حالة الأحرف */
  flexibleText: boolean;
}
export const DEFAULT_KEY_OPTIONS: KeyOptions = { ignoreLeadingZeros: true, ignoreSeparators: true, flexibleText: false };

export function normalizeKey(value: Cell | undefined, options: KeyOptions): string {
  let text = toLatinDigits(cellToText(value)).replace(/[\u200e\u200f\u202a-\u202e\u00a0]/g, " ").trim();
  if (text === "") return "";
  text = text.replace(/^'+/, "");                       // بادئة النص في إكسل
  if (/^-?\d+\.0+$/.test(text)) text = text.replace(/\.0+$/, "");   // 123.0 ← 123
  if (options.flexibleText) {
    text = text.normalize("NFKC").replace(/[\u064b-\u065f\u0670\u0640]/g, "")
      .replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").toLowerCase();
  }
  if (options.ignoreSeparators) text = text.replace(/[\s\-_.\u2010-\u2015]/g, "");
  else text = text.replace(/\s+/g, " ");
  if (options.ignoreLeadingZeros && /^\d+$/.test(text)) text = text.replace(/^0+(?=\d)/, "");
  return text;
}

export function parseNumber(value: Cell | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const raw = toLatinDigits(cellToText(value)).replace(/[٬\s\u00a0]/g, "").replace(/٫/g, ".");
  if (raw === "") return null;
  // «1,234.50» أو «1234,50»
  let cleaned = raw.replace(/[^\d.,\-]/g, "");
  if (cleaned === "" || cleaned === "-") return null;
  const lastComma = cleaned.lastIndexOf(","); const lastDot = cleaned.lastIndexOf(".");
  if (lastComma > -1 && lastDot > -1) cleaned = lastComma > lastDot ? cleaned.replace(/\./g, "").replace(",", ".") : cleaned.replace(/,/g, "");
  else if (lastComma > -1) cleaned = /,\d{1,3}$/.test(cleaned) && cleaned.split(",").length === 2 && cleaned.length - lastComma - 1 !== 3 ? cleaned.replace(",", ".") : cleaned.replace(/,/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

// ---------- بناء جدول من مصفوفة
export function tableFromRows(aoa: unknown[][], headerRow = 0): Table {
  const rows = aoa.map((row) => row.map(cellValue));
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const head = rows[headerRow] ?? [];
  const seen = new Map<string, number>();
  const headers = Array.from({ length: width }, (_, i) => {
    const base = cellToText(head[i]).trim() || `عمود ${colLetter(i)}`;
    const count = (seen.get(base) ?? 0) + 1; seen.set(base, count);
    return count > 1 ? `${base} (${count})` : base;
  });
  const body = rows.slice(headerRow + 1).filter((r) => r.some((c) => c !== null && cellToText(c).trim() !== ""))
    .map((r) => Array.from({ length: width }, (_, i) => r[i] ?? null));
  return { headers, rows: body };
}

// ---------- CSV
export function detectDelimiter(text: string): string {
  const sample = text.split(/\r?\n/).slice(0, 5).join("\n");
  const counts = [",", ";", "\t", "|"].map((d) => [d, sample.split(d).length - 1] as const);
  return counts.sort((a, b) => b[1] - a[1])[0][1] > 0 ? counts.sort((a, b) => b[1] - a[1])[0][0] : ",";
}

export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(text);
  const rows: string[][] = []; let row: string[] = []; let field = ""; let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i += 1; } else quoted = false; } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i += 1; row.push(field); rows.push(row); row = []; field = ""; }
    else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export function tableToCsv(table: Table): string {
  const esc = (c: Cell) => { const t = cellToText(c); return /[",\n\r;]/.test(t) || /^\s|\s$/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  return `\uFEFF${[table.headers, ...table.rows].map((r) => r.map(esc).join(",")).join("\r\n")}`;
}

// ---------- المطابقة
export interface ReconcileConfig {
  keyA: number; keyB: number;
  /** أعمدة B التي تُضاف إلى A (مثل XLOOKUP) */
  appendFromB: number[];
  /** مقارنة قيمتين رقميتين (مثل سعر A مقابل سعر B) */
  compare?: { a: number; b: number; tolerance: number };
  key: KeyOptions;
}

export interface ReconcileResult {
  merged: Table;
  missingInB: Table;
  missingInA: Table;
  duplicatesA: Table;
  duplicatesB: Table;
  differences: Table;
  summary: { rowsA: number; rowsB: number; matched: number; missingInB: number; missingInA: number; duplicatesA: number; duplicatesB: number; differences: number; emptyKeysA: number; emptyKeysB: number };
}

export const STATUS = { found: "موجود", missing: "غير موجود في B", dupB: "موجود (مكرر في B)", emptyKey: "مفتاح فارغ", same: "مطابق", diff: "فرق", nonNumeric: "غير رقمي" } as const;

export function reconcile(a: Table, b: Table, cfg: ReconcileConfig): ReconcileResult {
  const indexB = new Map<string, number[]>();
  let emptyB = 0;
  b.rows.forEach((row, i) => {
    const key = normalizeKey(row[cfg.keyB], cfg.key);
    if (key === "") { emptyB += 1; return; }
    const list = indexB.get(key); if (list) list.push(i); else indexB.set(key, [i]);
  });

  const appendHeaders = cfg.appendFromB.map((c) => `B: ${b.headers[c]}`);
  const headers = [...a.headers, ...appendHeaders, "حالة المطابقة", ...(cfg.compare ? ["الفرق (A − B)", "حالة الفرق"] : [])];
  const merged: Cell[][] = []; const missingInB: Cell[][] = []; const differences: Cell[][] = [];
  const usedB = new Set<number>(); const countA = new Map<string, number[]>();
  let emptyA = 0; let matched = 0; let diffCount = 0;

  a.rows.forEach((row, i) => {
    const key = normalizeKey(row[cfg.keyA], cfg.key);
    if (key === "") {
      emptyA += 1;
      merged.push([...row, ...cfg.appendFromB.map(() => null), STATUS.emptyKey, ...(cfg.compare ? [null, null] : [])]);
      return;
    }
    const list = countA.get(key); if (list) list.push(i); else countA.set(key, [i]);
    const hits = indexB.get(key);
    if (!hits) {
      missingInB.push(row);
      merged.push([...row, ...cfg.appendFromB.map(() => null), STATUS.missing, ...(cfg.compare ? [null, null] : [])]);
      return;
    }
    matched += 1; hits.forEach((h) => usedB.add(h));
    const first = b.rows[hits[0]];
    const extra: Cell[] = cfg.appendFromB.map((c) => first[c] ?? null);
    let tail: Cell[] = [];
    if (cfg.compare) {
      const va = parseNumber(row[cfg.compare.a]); const vb = parseNumber(first[cfg.compare.b]);
      if (va === null || vb === null) tail = [null, STATUS.nonNumeric];
      else {
        const delta = Math.round((va - vb) * 1e6) / 1e6;
        const isDiff = Math.abs(delta) > cfg.compare.tolerance + 1e-9;
        tail = [delta, isDiff ? STATUS.diff : STATUS.same];
        if (isDiff) { diffCount += 1; differences.push([...row, ...extra, hits.length > 1 ? STATUS.dupB : STATUS.found, ...tail]); }
      }
    }
    merged.push([...row, ...extra, hits.length > 1 ? STATUS.dupB : STATUS.found, ...tail]);
  });

  const missingInA = b.rows.filter((_, i) => !usedB.has(i) && normalizeKey(b.rows[i][cfg.keyB], cfg.key) !== "");
  const dupA = [...countA.values()].filter((l) => l.length > 1).flatMap((l) => l.map((i) => a.rows[i]));
  const dupB = [...indexB.values()].filter((l) => l.length > 1).flatMap((l) => l.map((i) => b.rows[i]));

  return {
    merged: { headers, rows: merged },
    missingInB: { headers: a.headers, rows: missingInB },
    missingInA: { headers: b.headers, rows: missingInA },
    duplicatesA: { headers: a.headers, rows: dupA },
    duplicatesB: { headers: b.headers, rows: dupB },
    differences: { headers, rows: differences },
    summary: { rowsA: a.rows.length, rowsB: b.rows.length, matched, missingInB: missingInB.length, missingInA: missingInA.length, duplicatesA: dupA.length, duplicatesB: dupB.length, differences: diffCount, emptyKeysA: emptyA, emptyKeysB: emptyB },
  };
}

/** معادلات إكسل المكافئة لما فعلته المطابقة، جاهزة للنسخ (الصف 2 هو أول صف بيانات). */
export function lookupFormulas(a: Table, b: Table, cfg: ReconcileConfig, nameB = "B"): string[] {
  const kA = colLetter(cfg.keyA); const kB = colLetter(cfg.keyB);
  const sheet = /^[A-Za-z0-9_]+$/.test(nameB) ? nameB : `'${nameB.replace(/'/g, "''")}'`;
  const out: string[] = [];
  for (const c of cfg.appendFromB) {
    const col = colLetter(c);
    out.push(`${b.headers[c]} (XLOOKUP):  =XLOOKUP(${kA}2,${sheet}!$${kB}:$${kB},${sheet}!$${col}:$${col},"غير موجود")`);
    out.push(`${b.headers[c]} (VLOOKUP):  =IFERROR(VLOOKUP(${kA}2,${sheet}!$${kB}:$${col},${c - cfg.keyB + 1},FALSE),"غير موجود")` + (c < cfg.keyB ? "   ← VLOOKUP لا يبحث لليسار؛ استخدم XLOOKUP أو INDEX/MATCH" : ""));
  }
  out.push(`حالة المطابقة:  =IF(COUNTIF(${sheet}!$${kB}:$${kB},${kA}2)=0,"غير موجود في B","موجود")`);
  if (cfg.compare) out.push(`الفرق:  =${colLetter(cfg.compare.a)}2-XLOOKUP(${kA}2,${sheet}!$${kB}:$${kB},${sheet}!$${colLetter(cfg.compare.b)}:$${colLetter(cfg.compare.b)})`);
  out.push("ملاحظة: إكسل يطابق الباركود كنص أو رقم بشكل صارم؛ إن اختلف النوع بين الملفين لن تنجح المعادلة، بينما المطابقة هنا توحّد النوع والأصفار.");
  return out;
}

// ---------- التنظيف
export interface CleanOptions {
  trimSpaces: boolean;          // مسافات زائدة ومسافات غير مرئية
  latinDigits: boolean;         // ٠١٢ → 012
  removeEmptyRows: boolean;
  removeDuplicates: boolean;    // حسب عمود المفتاح
  fixBarcodes: boolean;         // 6.22E+12 / 123.0 / مسافات → رقم صحيح كنص
  keyColumn: number;
}

export interface CleanReport { trimmed: number; digitsConverted: number; emptyRemoved: number; duplicatesRemoved: number; barcodesFixed: number }

export function cleanTable(table: Table, o: CleanOptions): { table: Table; report: CleanReport } {
  const report: CleanReport = { trimmed: 0, digitsConverted: 0, emptyRemoved: 0, duplicatesRemoved: 0, barcodesFixed: 0 };
  let rows = table.rows.map((row) => row.map((cell, ci) => {
    let v: Cell = cell;
    if (typeof v === "string") {
      if (o.trimSpaces) { const t = v.replace(/[\u00a0\u200b\u200e\u200f]/g, " ").replace(/\s+/g, " ").trim(); if (t !== v) report.trimmed += 1; v = t; }
      if (o.latinDigits && /[٠-٩۰-۹]/.test(v)) { v = toLatinDigits(v); report.digitsConverted += 1; }
    }
    if (o.fixBarcodes && ci === o.keyColumn && v !== null) {
      const text = cellToText(v).trim();
      let fixed: string | null = null;
      if (/^\d+(\.0+)?$/.test(text) && text.includes(".")) fixed = text.replace(/\.0+$/, "");
      else if (/^\d(\.\d+)?e\+?\d+$/i.test(text)) { const n = Number(text); if (Number.isFinite(n)) fixed = BigInt(Math.round(n)).toString(); }
      else if (typeof v === "number" && Number.isInteger(v)) fixed = String(v);
      else if (/^[\d\s-]+$/.test(text) && /[\s-]/.test(text)) fixed = text.replace(/[\s-]/g, "");
      if (fixed !== null && fixed !== v) { v = fixed; report.barcodesFixed += 1; }
    }
    return v;
  }));
  if (o.removeEmptyRows) { const before = rows.length; rows = rows.filter((r) => r.some((c) => c !== null && cellToText(c).trim() !== "")); report.emptyRemoved = before - rows.length; }
  if (o.removeDuplicates) {
    const seen = new Set<string>(); const before = rows.length;
    rows = rows.filter((r) => { const key = normalizeKey(r[o.keyColumn], DEFAULT_KEY_OPTIONS); if (key === "") return true; if (seen.has(key)) return false; seen.add(key); return true; });
    report.duplicatesRemoved = before - rows.length;
  }
  return { table: { headers: table.headers, rows }, report };
}
