/**
 * Locale-aware formatting helpers for the desk UI. Pure functions — safe on server and client.
 * Arabic uses Arabic-Indic digits (١٢٣) via the `nu-arab` numbering system.
 */
import type { WorkspaceDeskUiLabels } from "@/app/_lib/i18n/deskUi.en";

export type DeskLocale = "en" | "ar";

const INTL_LOCALE: Record<DeskLocale, string> = {
  en: "en-GB",
  ar: "ar-u-nu-arab",
};

export function intlLocale(locale: string): string {
  return locale === "ar" ? INTL_LOCALE.ar : INTL_LOCALE.en;
}

/** Replace `{key}` placeholders. Unknown keys are left as-is. */
export function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? String(values[k]) : m));
}

export function formatNumber(n: number, locale: string): string {
  return new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: 1 }).format(n);
}

/** Whole days between `iso` and now (floored, never negative). Null when the date is missing/invalid. */
export function daysSince(iso: string | null | undefined, now: number = Date.now()): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now - t) / 86_400_000));
}

/** "Today" / "1 day ago" / "منذ ١٧ يوماً" — Arabic plural forms handled by the label set. */
export function formatAge(days: number, ui: WorkspaceDeskUiLabels, locale: string): string {
  if (days <= 0) return ui.ageToday;
  if (days === 1) return ui.ageOneDay;
  if (days === 2) return ui.ageTwoDays;
  const n = formatNumber(days, locale);
  return fillTemplate(days <= 10 ? ui.ageFewDays : ui.ageManyDays, { n });
}

export function formatFullDate(d: Date, locale: string): string {
  return new Intl.DateTimeFormat(intlLocale(locale), {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(d);
}

export function formatDateTime(iso: string | null | undefined, locale: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium", timeStyle: "short" }).format(d);
}

/** dd/mm/yyyy (UTC date parts — due dates are stored as 00:00Z). Latin digits so the input stays editable. */
export function isoToDdMmYyyy(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${d.getUTCFullYear()}`;
}

/** Same as {@link isoToDdMmYyyy} but in the UI's digits, for read-only display. */
export function formatDdMmYyyy(iso: string | null | undefined, locale: string): string {
  const s = isoToDdMmYyyy(iso);
  if (!s || locale !== "ar") return s;
  return s.replace(/\d/g, (c) => "٠١٢٣٤٥٦٧٨٩"[Number(c)]!);
}

/**
 * Parse a dd/mm/yyyy entry (accepts Arabic-Indic digits and `-` or `.` separators) into the
 * `YYYY-MM-DD` string the due-date API already accepts. Null when incomplete or not a real date.
 */
export function parseDdMmYyyy(raw: string): string | null {
  const latin = raw
    .trim()
    .replace(/[٠-٩]/g, (c) => String("٠١٢٣٤٥٦٧٨٩".indexOf(c)))
    .replace(/[.\-\s]/g, "/");
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(latin);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export type FileKind =
  | "document"
  | "pdf"
  | "image"
  | "audio"
  | "video"
  | "sheet"
  | "slides"
  | "archive"
  | "text"
  | "other";

const EXT_KIND: Record<string, FileKind> = {
  doc: "document", docx: "document", odt: "document", rtf: "document", pages: "document",
  pdf: "pdf",
  jpg: "image", jpeg: "image", png: "image", gif: "image", webp: "image", heic: "image", heif: "image", bmp: "image", svg: "image", tif: "image", tiff: "image",
  mp3: "audio", m4a: "audio", wav: "audio", aac: "audio", ogg: "audio", opus: "audio", amr: "audio", flac: "audio",
  mp4: "video", mov: "video", m4v: "video", webm: "video", avi: "video", mkv: "video", "3gp": "video",
  xls: "sheet", xlsx: "sheet", csv: "sheet", ods: "sheet", numbers: "sheet",
  ppt: "slides", pptx: "slides", odp: "slides", key: "slides",
  zip: "archive", rar: "archive", "7z": "archive", gz: "archive", tar: "archive",
  txt: "text", md: "text", json: "text",
};

export function fileExtension(name: string): string {
  const base = name.trim().split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

/** Kind from extension first, MIME family second. */
export function fileKind(name: string, mimeType: string | null | undefined): FileKind {
  const ext = fileExtension(name);
  if (ext && EXT_KIND[ext]) return EXT_KIND[ext]!;
  const mime = (mimeType ?? "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  if (mime === "application/pdf") return "pdf";
  if (mime.includes("wordprocessing") || mime === "application/msword") return "document";
  if (mime.includes("spreadsheet") || mime.includes("excel")) return "sheet";
  if (mime.includes("presentation") || mime.includes("powerpoint")) return "slides";
  if (mime.includes("zip") || mime.includes("compressed")) return "archive";
  if (mime.startsWith("text/")) return "text";
  return "other";
}

/** Short badge text: the extension (DOCX, PDF, JPG…), or a kind fallback when there is none. */
export function fileBadge(name: string, kind: FileKind): string {
  const ext = fileExtension(name);
  if (ext && ext.length <= 5) return ext.toUpperCase();
  const fallback: Record<FileKind, string> = {
    document: "DOC", pdf: "PDF", image: "IMG", audio: "AUD", video: "VID",
    sheet: "XLS", slides: "PPT", archive: "ZIP", text: "TXT", other: "FILE",
  };
  return fallback[kind];
}

export function fileKindLabel(kind: FileKind, ui: WorkspaceDeskUiLabels): string {
  switch (kind) {
    case "document": return ui.fileTypeDocument;
    case "pdf": return ui.fileTypePdf;
    case "image": return ui.fileTypeImage;
    case "audio": return ui.fileTypeAudio;
    case "video": return ui.fileTypeVideo;
    case "sheet": return ui.fileTypeSheet;
    case "slides": return ui.fileTypeSlides;
    case "archive": return ui.fileTypeArchive;
    case "text": return ui.fileTypeText;
    default: return ui.fileTypeOther;
  }
}

export function formatFileSize(size: number | null | undefined, ui: WorkspaceDeskUiLabels, locale: string): string | null {
  if (size === null || size === undefined || !Number.isFinite(size) || size < 0) return null;
  if (size < 1024) return `${formatNumber(size, locale)} ${ui.unitBytes}`;
  const kb = size / 1024;
  if (kb < 1024) return `${formatNumber(kb >= 100 ? Math.round(kb) : Math.round(kb * 10) / 10, locale)} ${ui.unitKB}`;
  const mb = kb / 1024;
  if (mb < 1024) return `${formatNumber(Math.round(mb * 10) / 10, locale)} ${ui.unitMB}`;
  return `${formatNumber(Math.round((mb / 1024) * 10) / 10, locale)} ${ui.unitGB}`;
}

/** First letter for an avatar (works for Arabic and Latin names). */
export function nameInitial(name: string | null | undefined): string {
  const t = (name ?? "").trim();
  if (!t) return "";
  return Array.from(t)[0]!.toLocaleUpperCase();
}

/** Readable name from an email local part, e.g. "sara.ahmed@x" → "Sara Ahmed". Never returns the email. */
export function nameFromEmail(email: string | null | undefined): string | null {
  const e = (email ?? "").trim();
  if (!e) return null;
  const local = e.includes("@") ? e.slice(0, e.indexOf("@")) : e;
  const words = local.replace(/[._\-+]+/g, " ").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  return words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
}
