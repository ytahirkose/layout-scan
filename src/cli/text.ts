import { sanitizeErrorText } from "../core/text-safety";

export function capText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const notice = `\n... output truncated (${text.length} chars total); call get_layout_snapshot or lower maxPerCategory for a compact view.`;
  const cut = text.slice(0, Math.max(0, maxChars - notice.length));
  const lastNewline = cut.lastIndexOf("\n");
  return `${lastNewline > 0 ? cut.slice(0, lastNewline) : cut}${notice}`;
}

/** First non-empty line of a (possibly page-controlled) message, with every unsafe character removed. */
export function firstLine(text: string): string {
  const lines = sanitizeErrorText(text)
    .split("\n")
    .map((l) => l.trim());
  return lines.find(Boolean) ?? "";
}
