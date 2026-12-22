import type { ReactSourceInfo } from '../types';

// Control characters that can forge lines or terminal output: C0 (incl. TAB, CR, LF, ESC), DEL,
// C1 (incl. CSI/OSC), U+2028/U+2029 line separators, and bidi marks/overrides/isolates
// ("Trojan Source", incl. U+061C ALM). Also invisible characters that can hide text from a
// human reviewer while a model still reads it: Unicode tag characters U+E0000–U+E007F ("ASCII
// smuggling"), U+200B, U+2060–U+2064, U+FEFF and the interlinear annotation marks U+FFF9–U+FFFB.
// ZWNJ/ZWJ (U+200C/U+200D) are kept: several scripts and emoji sequences need them.
// eslint-disable-next-line no-control-regex
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2028\u2029\u2060-\u2064\u2066-\u2069\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]+/gu;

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

// Same set minus CR/LF, for formats that escape line breaks themselves (GitHub workflow commands).
// eslint-disable-next-line no-control-regex
const UNSAFE_INLINE_RE = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]+/gu;

/** Like {@link toSingleLine} but keeps CR/LF (for callers that escape line breaks themselves). */
export function stripControlChars(value: string): string {
  return value.replace(UNSAFE_INLINE_RE, ' ');
}

const MAX_SANITIZE_DEPTH = 32;

/**
 * Returns a copy of a page-produced value (e.g. a `LayoutReport` returned by `page.evaluate`) in
 * which every string is passed through {@link toSingleLine}. The page runs the audit in its own
 * JavaScript world and could replace globals such as `CSS.escape`, so selectors, messages and
 * fixes are never trusted to be free of control/escape characters. Non-JSON values are dropped.
 */
export function sanitizePageValue<T>(value: T): T {
  const walk = (input: unknown, depth: number): unknown => {
    if (typeof input === 'string') return toSingleLine(input);
    if (input === null || typeof input === 'number' || typeof input === 'boolean') return input;
    if (depth >= MAX_SANITIZE_DEPTH || typeof input !== 'object') return undefined;
    if (Array.isArray(input)) return input.map((item) => walk(item, depth + 1));
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(input as Record<string, unknown>)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      const next = walk((input as Record<string, unknown>)[key], depth + 1);
      if (next !== undefined) out[toSingleLine(key)] = next;
    }
    return out;
  };
  return walk(value, 0) as T;
}
