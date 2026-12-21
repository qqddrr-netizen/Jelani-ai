import readXlsxFile from "read-excel-file/browser";
import { parseCsv } from "./sheet-tools";

export interface RawSheet { name: string; aoa: unknown[][] }
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_ROWS = 200_000;

/** يقرأ xlsx وcsv وtxt إلى مصفوفات خام (المعالجة كلها داخل متصفحك، لا يُرفع شيء للخادم). */
export async function loadSpreadsheet(file: File): Promise<RawSheet[]> {
  if (file.size > MAX_BYTES) throw new Error("الملف أكبر من 25 ميغابايت.");
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  if (ext === "xls") throw new Error("صيغة xls القديمة غير مدعومة. افتح الملف في إكسل واحفظه بصيغة xlsx ثم ارفعه.");
  if (ext === "csv" || ext === "tsv" || ext === "txt") return [{ name: file.name, aoa: parseCsv(await file.text()).slice(0, MAX_ROWS) }];
  if (ext !== "xlsx") throw new Error("الصيغ المدعومة: xlsx وcsv وtxt.");
  const sheets = await readXlsxFile(file);
  return sheets.map(({ sheet, data }) => ({ name: sheet, aoa: (data as unknown[][]).slice(0, MAX_ROWS) }));
}
