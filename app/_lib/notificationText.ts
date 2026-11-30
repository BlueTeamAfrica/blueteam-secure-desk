/**
 * Pure text helpers for notification titles (email + bell). No server/client deps, so the
 * bell and the server share them.
 */

/** C0/C1 controls, line/paragraph separators, BOM, and every bidi mark/embedding/override/isolate. */
const UNSAFE_CHARS =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** Truncates by code point (never splits a surrogate pair) and appends "…" when cut. */
export function truncateWithEllipsis(text: string, maxLen: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxLen) return text;
  return `${chars.slice(0, Math.max(1, maxLen - 1)).join("").trimEnd()}…`;
}

/**
 * Cleans a story title for display in a notification: NFC, removes control and bidi-override
 * characters (so a title can't reorder the surrounding text), collapses whitespace, caps length.
 * Returns null when nothing printable is left.
 */
export function sanitizeNotificationTitle(raw: string | null | undefined, maxLen = 200): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.normalize("NFC").replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return truncateWithEllipsis(cleaned, maxLen);
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Fills `{title}` (and any other `{key}`) in a template for an HTML email body.
 * The template text and every value are HTML-escaped; the title is wrapped in
 * <bdi dir="auto"> so Arabic and Latin text never reorder around it.
 */
export function fillTemplateHtml(template: string, vars: { title: string } & Record<string, string>): string {
  return template
    .split(/(\{\w+\})/g)
    .map((part) => {
      const m = /^\{(\w+)\}$/.exec(part);
      if (!m) return escapeHtml(part);
      const value = vars[m[1]];
      if (value === undefined) return escapeHtml(part);
      return m[1] === "title" ? `<bdi dir="auto">${escapeHtml(value)}</bdi>` : escapeHtml(value);
    })
    .join("");
}

/**
 * Fills `{key}` placeholders for plain text. With `isolate`, the title is wrapped in
 * FSI…PDI (U+2068/U+2069) so it can't reorder the surrounding text in plain-text clients.
 */
export function fillTemplateText(
  template: string,
  vars: { title: string } & Record<string, string>,
  opts: { isolate?: boolean } = {},
): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => {
    const value = vars[key];
    if (value === undefined) return whole;
    return key === "title" && opts.isolate ? `\u2068${value}\u2069` : value;
  });
}
