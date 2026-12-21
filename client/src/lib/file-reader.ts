import mammoth from "mammoth";
import readXlsxFile from "read-excel-file/browser";

export type AttachmentKind = "image" | "document";

export interface ReadAttachment {
  id: string;
  name: string;
  size: number;
  type: string;
  kind: AttachmentKind;
  previewUrl: string | null;
  imageDataUrl?: string | null;
  extractedText: string;
  error: string | null;
}

const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_TEXT_CHARS = 12000;
const MAX_PDF_PAGES = 12;
const MAX_IMAGE_EDGE = 1600;

function extension(name: string): string {
  return name.toLowerCase().split(".").pop() ?? "";
}

function limitText(text: string): string {
  const normalized = text.replace(/\u0000/g, "").replace(/\r/g, "").trim();
  const suffix = "\n[… تم اختصار النص محليًا …]";
  return normalized.length > MAX_TEXT_CHARS ? `${normalized.slice(0, MAX_TEXT_CHARS - suffix.length)}${suffix}` : normalized;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("IMAGE_READ_FAILED"));
    reader.onerror = () => reject(reader.error ?? new Error("IMAGE_READ_FAILED"));
    reader.readAsDataURL(file);
  });
}

async function compressImage(file: File): Promise<string> {
  const source = await fileToDataUrl(file);
  if (typeof document === "undefined") return source;
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("IMAGE_DECODE_FAILED"));
    element.src = source;
  });
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale));
  canvas.height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale));
  const context = canvas.getContext("2d");
  if (!context) return source;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.82);
}

async function readPdf(file: File): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const buffer = await file.arrayBuffer();
  const document = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
  const pages: string[] = [];
  const pageCount = Math.min(document.numPages, MAX_PDF_PAGES);
  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    const text = content.items.map((item) => "str" in item ? item.str : "").join(" ").trim();
    pages.push(`صفحة ${pageNumber}\n${text}`);
  }
  if (document.numPages > MAX_PDF_PAGES) pages.push(`[… تمت قراءة أول ${MAX_PDF_PAGES} صفحات فقط …]`);
  return limitText(pages.join("\n\n"));
}

async function readWord(file: File): Promise<string> {
  const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return limitText(result.value);
}

async function readSpreadsheet(file: File): Promise<string> {
  const sheets = await readXlsxFile(file);
  const formattedSheets = sheets.map(({ sheet, data }) => {
    const rows = data.map((row) => row.map((value) => String(value ?? "")).join("\t")).join("\n");
    return `ورقة: ${sheet}\n${rows}`;
  });
  return limitText(formattedSheets.join("\n\n"));
}

async function readPlainText(file: File): Promise<string> {
  return limitText(await file.text());
}

export async function readAttachment(file: File): Promise<ReadAttachment> {
  const id = `${file.name}-${file.size}-${file.lastModified}-${crypto.randomUUID?.() ?? Date.now()}`;
  const type = file.type || "application/octet-stream";
  const ext = extension(file.name);
  const isImage = type.startsWith("image/");
  const base: ReadAttachment = { id, name: file.name, size: file.size, type, kind: isImage ? "image" : "document", previewUrl: isImage ? URL.createObjectURL(file) : null, imageDataUrl: null, extractedText: "", error: null };
  if (file.size > MAX_FILE_BYTES) return { ...base, error: "الملف أكبر من 12 ميغابايت." };
  if (isImage) {
    try {
      return { ...base, imageDataUrl: await compressImage(file) };
    } catch {
      return { ...base, error: "تعذر تجهيز الصورة للرؤية. جرّب صورة أخرى." };
    }
  }
  try {
    if (type === "application/pdf" || ext === "pdf") base.extractedText = await readPdf(file);
    else if (type.includes("word") || type.includes("officedocument.wordprocessingml") || ext === "docx") base.extractedText = await readWord(file);
    else if (type.includes("spreadsheet") || type.includes("excel") || ext === "xlsx") base.extractedText = await readSpreadsheet(file);
    else if (["txt", "md", "csv", "json", "log"].includes(ext) || type.startsWith("text/")) base.extractedText = await readPlainText(file);
    else base.error = "نوع الملف غير مدعوم في المرحلة الأولى.";
  } catch {
    base.error = "تعذر قراءة الملف محليًا. جرّب ملفًا آخر أو انسخ النص يدويًا.";
  }
  return base;
}

export function buildAttachmentContext(attachments: ReadAttachment[]): string {
  const blocks = attachments.filter((attachment) => attachment.extractedText && !attachment.error).map((attachment) => `--- ${attachment.name} ---\n${attachment.extractedText}`);
  return limitText(blocks.join("\n\n"));
}

export function buildImageInputs(attachments: ReadAttachment[]): Array<{ name: string; mimeType: string; dataUrl: string }> {
  return attachments.filter((attachment) => attachment.kind === "image" && attachment.imageDataUrl && !attachment.error).map((attachment) => ({ name: attachment.name, mimeType: "image/jpeg", dataUrl: attachment.imageDataUrl as string }));
}
