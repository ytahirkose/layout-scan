import type { ReactSourceInfo } from '../types';

// Line terminators and other control characters (C0, DEL, C1, U+2028/U+2029).
// eslint-disable-next-line no-control-regex
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

/**
 * Collapses control characters (incl. CR/LF) into single spaces so a page-controlled string
 * (selector, React component name, file name) can never start a new line in agent output,
 * CI logs (GitHub `::error` workflow commands), or Markdown. Non-strings become `''`.
 */
export function toSingleLine(value: unknown): string {
  if (typeof value !== 'string') return value === undefined || value === null ? '' : String(value).replace(UNSAFE_TEXT_RE, ' ');
  return value.replace(UNSAFE_TEXT_RE, ' ');
}

/**
 * Defensive re-validation of a `ReactSourceInfo` that may come from an untrusted page or a
 * hand-edited baseline JSON file: keeps only string names / finite non-negative line numbers.
 */
export function safeReactSource(source: unknown): ReactSourceInfo | undefined {
  if (!source || typeof source !== 'object') return undefined;
  const raw = source as Record<string, unknown>;
  const componentName =
    typeof raw.componentName === 'string' && raw.componentName.trim()
      ? toSingleLine(raw.componentName).trim().slice(0, 120)
      : 'UnknownComponent';
  const fileName =
    typeof raw.fileName === 'string' && raw.fileName.trim()
      ? toSingleLine(raw.fileName).trim().slice(0, 512)
      : undefined;
  const int = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;
  const lineNumber = fileName ? int(raw.lineNumber) : undefined;
  const columnNumber = fileName ? int(raw.columnNumber) : undefined;
  return {
    componentName,
    ...(fileName ? { fileName } : {}),
    ...(lineNumber !== undefined ? { lineNumber } : {}),
    ...(columnNumber !== undefined ? { columnNumber } : {}),
  };
}
