import { saveAs } from "file-saver";
import type { Message } from "../api";
import { tableToCsv, type Table } from "./sheet-tools";
import { buildXlsx, type SheetInput } from "./xlsx-write";

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const safeName = (name: string) => name.replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 40) || "export";

export function downloadXlsx(sheets: SheetInput[], filename: string): void {
  saveAs(new Blob([buildXlsx(sheets).buffer as ArrayBuffer], { type: XLSX_TYPE }), `${safeName(filename)}.xlsx`);
}

export function downloadCsv(table: Table, filename: string): void {
  saveAs(new Blob([tableToCsv(table)], { type: "text/csv;charset=utf-8" }), `${safeName(filename)}.csv`);
}

export function exportConversationXlsx(messages: Message[], title: string): void {
  const table: Table = { headers: ["الدور", "المحتوى", "المزود", "النموذج", "الوقت"], rows: messages.map((m) => [m.role === "user" ? "أنا" : "المساعد", m.content, m.provider ?? "", m.model ?? "", m.createdAt]) };
  downloadXlsx([{ name: "المحادثة", table }], title || "conversation");
}
