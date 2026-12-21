import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_KEY_OPTIONS, cleanTable, lookupFormulas, normalizeKey, parseCsv, parseNumber, reconcile, tableFromRows, tableToCsv, type Cell, type Table } from "../client/src/lib/sheet-tools";
import { buildXlsx } from "../client/src/lib/xlsx-write";

const A: Table = tableFromRows([
  ["الباركود", "الصنف", "السعر"],
  ["6221031000011", "حليب", 1.25],
  ["0622103100002", "جبن", "2,50"],
  ["٦٢٢١٠٣١٠٠٠٠٠٣", "زبادي", 0.75],
  ["6221031000004", "لبنة", 3],
  ["6221031000004", "لبنة مكرر", 3],
  [null, "بلا مفتاح", 1],
]);
const B: Table = tableFromRows([
  ["code", "name", "price"],
  ["6221031000011", "Milk", 1.25],
  ["6221031000002", "Cheese", 2.75],     // مفتاح مختلف (13 رقمًا) فلا يطابق أي صف في A
  ["622103100002", "Cheese2", 2.5],      // يطابق 0622103100002 بعد تجاهل الصفر البادئ
  ["6221031000003", "Yogurt", 0.8],
  ["6221031000099", "Extra", 9],
  ["6221031000099", "Extra dup", 9],
]);

describe("أدوات الجداول", () => {
  it("يوحّد المفاتيح: أرقام عربية، أصفار بادئة، مسافات، 123.0", () => {
    const o = DEFAULT_KEY_OPTIONS;
    expect(normalizeKey("٦٢٢١٠٣١", o)).toBe("6221031");
    expect(normalizeKey("0622103100002", o)).toBe("622103100002");
    expect(normalizeKey(" 6221 031-0002 ", o)).toBe("62210310002");
    expect(normalizeKey("123.0", o)).toBe("123");
    expect(normalizeKey(6221031000011, o)).toBe("6221031000011");
    expect(normalizeKey(null, o)).toBe("");
    expect(normalizeKey("00", o)).toBe("0");
    expect(normalizeKey("أحمد", { ...o, flexibleText: true })).toBe(normalizeKey("احمد", { ...o, flexibleText: true }));
    expect(normalizeKey("0012", { ...o, ignoreLeadingZeros: false })).toBe("0012");
  });

  it("يقرأ الأرقام بأشكالها", () => {
    expect(parseNumber("2,50")).toBe(2.5);
    expect(parseNumber("1,234.50")).toBe(1234.5);
    expect(parseNumber("1.234,50")).toBe(1234.5);
    expect(parseNumber("1,234")).toBe(1234);
    expect(parseNumber("٣٫٥")).toBe(3.5);
    expect(parseNumber("12 د.ك")).toBe(12);
    expect(parseNumber("abc")).toBeNull();
    expect(parseNumber("")).toBeNull();
  });

  it("المطابقة: موجود/غير موجود/مكرر/مفتاح فارغ/فروق السعر", () => {
    const r = reconcile(A, B, { keyA: 0, keyB: 0, appendFromB: [1, 2], key: DEFAULT_KEY_OPTIONS, compare: { a: 2, b: 2, tolerance: 0 } });
    const status = r.merged.rows.map((row: Cell[]) => row[r.merged.headers.indexOf("حالة المطابقة")]);
    expect(status).toEqual(["موجود", "موجود", "موجود", "غير موجود في B", "غير موجود في B", "مفتاح فارغ"]);
    expect(r.summary).toMatchObject({ rowsA: 6, rowsB: 6, matched: 3, missingInB: 2, emptyKeysA: 1, duplicatesA: 2, duplicatesB: 2 });
    expect(r.merged.headers).toEqual(["الباركود", "الصنف", "السعر", "B: name", "B: price", "حالة المطابقة", "الفرق (A − B)", "حالة الفرق"]);
    // السعر "2,50" في A مقابل 2.5 في B → لا فرق. 0.75 مقابل 0.8 → فرق −0.05
    expect(r.merged.rows[1].slice(-2)).toEqual([0, "مطابق"]);
    expect(r.merged.rows[2].slice(-2)).toEqual([-0.05, "فرق"]);
    expect(r.summary.differences).toBe(1);
    expect(r.differences.rows).toHaveLength(1);
    expect(r.missingInA.rows.map((x: Cell[]) => x[0])).toEqual(["6221031000002", "6221031000099", "6221031000099"]);
  });

  it("السماحية تعفي الفروق الصغيرة", () => {
    const r = reconcile(A, B, { keyA: 0, keyB: 0, appendFromB: [2], key: DEFAULT_KEY_OPTIONS, compare: { a: 2, b: 2, tolerance: 0.05 } });
    expect(r.summary.differences).toBe(0);
  });

  it("مفتاح مكرر في B يُعلَّم ولا يضاعف الصفوف", () => {
    const a = tableFromRows([["k"], ["6221031000099"]]);
    const r = reconcile(a, B, { keyA: 0, keyB: 0, appendFromB: [1], key: DEFAULT_KEY_OPTIONS });
    expect(r.merged.rows).toHaveLength(1);
    expect(r.merged.rows[0]).toEqual(["6221031000099", "Extra", "موجود (مكرر في B)"]);
  });

  it("يولّد معادلات XLOOKUP/VLOOKUP صحيحة", () => {
    const f = lookupFormulas(A, B, { keyA: 0, keyB: 0, appendFromB: [2], key: DEFAULT_KEY_OPTIONS }, "Sheet2");
    expect(f[0]).toContain('=XLOOKUP(A2,Sheet2!$A:$A,Sheet2!$C:$C,"غير موجود")');
    expect(f[1]).toContain("=IFERROR(VLOOKUP(A2,Sheet2!$A:$C,3,FALSE)");
  });

  it("CSV: اقتباس وفواصل وأسطر ومحدد تلقائي وBOM", () => {
    const t: Table = { headers: ["a", "b"], rows: [["x,y", 'قال "نعم"'], ["سطر\nجديد", 5], [null, "00123"]] };
    const csv = tableToCsv(t);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(parseCsv(csv)).toEqual([["a", "b"], ["x,y", 'قال "نعم"'], ["سطر\nجديد", "5"], ["", "00123"]]);
    expect(parseCsv("a;b\r\n1;2\r\n")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("التنظيف: مسافات، أرقام عربية، باركود علمي، تكرار", () => {
    const t = tableFromRows([["k", "n"], ["  ٦٢٢١٠٣١  ", "  حليب   طازج "], ["6.221031E+6", "x"], ["6221031", "dup"], ["123.0", "y"], [null, null]]);
    const { table, report } = cleanTable(t, { trimSpaces: true, latinDigits: true, fixBarcodes: true, removeEmptyRows: true, removeDuplicates: true, keyColumn: 0 });
    expect(table.rows.map((r: Cell[]) => r[0])).toEqual(["6221031", "123"]);
    expect(table.rows[0][1]).toBe("حليب طازج");
    expect(report).toMatchObject({ duplicatesRemoved: 2 });
  });

  it("ملف xlsx المُصدَّر صالح ويفتحه openpyxl: عدة أوراق، أرقام كبيرة، RTL، حروف خاصة", () => {
    const big: Table = { headers: ["باركود", "نص", "سعر"], rows: [[6221031000011, "a & b <c> \"d\"", 1.5], ["0622103100002", "سطر\nثانٍ", null]] };
    const bytes = buildXlsx([{ name: "النتيجة", table: big }, { name: "غير موجود في B", table: big }, { name: "bad/name:*?", table: big }]);
    const dir = mkdtempSync(join(tmpdir(), "xl-"));
    const file = join(dir, "out.xlsx");
    writeFileSync(file, bytes);
    const out = execFileSync("python3", ["-I", "-c", `
import openpyxl, json, sys
wb = openpyxl.load_workbook(sys.argv[1])
ws = wb.worksheets[0]
print(json.dumps({"names": wb.sheetnames, "a2": ws["A2"].value, "fmt": ws["A2"].number_format, "b2": ws["B2"].value, "a3": ws["A3"].value, "c3": ws["C3"].value, "rtl": ws.sheet_view.rightToLeft, "bold": ws["A1"].font.b, "freeze": ws.freeze_panes, "filter": ws.auto_filter.ref}, ensure_ascii=False))
`, file]).toString();
    const info = JSON.parse(out);
    expect(info.names).toEqual(["النتيجة", "غير موجود في B", "bad name"]);
    expect(info.a2).toBe(6221031000011);
    expect(info.fmt).toBe("0");                 // لا يعرض 6.22E+12
    expect(info.b2).toBe('a & b <c> "d"');
    expect(info.a3).toBe("0622103100002");      // الصفر الأول محفوظ كنص
    expect(info.c3).toBeNull();
    expect(info.rtl).toBe(true);
    expect(info.bold).toBe(true);
    expect(info.freeze).toBe("A2");
    expect(info.filter).toBe("A1:C3");
  });
});
