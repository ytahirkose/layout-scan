import type { ReactSourceInfo } from "../types";

// Page-controlled text is cleaned in one linear pass (`u` flag, Node 18 compatible):
// - Line breaks and controls that can forge lines or terminal output — C0 (incl. TAB, CR, LF,
//   ESC), DEL, C1 (incl. CSI/OSC) and U+2028/U+2029 — become a single space.
// - Invisible format characters (`\p{Cf}`: bidi marks/overrides/isolates incl. U+061C, U+200B,
//   U+2060–U+2064, U+FEFF, U+FFF9–U+FFFB, Unicode tag characters U+E0000–U+E007F used for "ASCII
//   smuggling", soft hyphen, ...) and every other default-ignorable code point (variation
//   selectors incl. U+E0100–U+E01EF "emoji smuggling", Hangul fillers, U+034F, U+180B–U+180F,
//   ...) are removed (replaced by nothing, so `.a\u200Bb` stays one selector). They can hide text
//   from a human reviewer that a model still reads.
// Kept: ZWNJ/ZWJ (U+200C/U+200D, needed by several scripts and emoji sequences), the emoji/text
// presentation selectors U+FE0E/U+FE0F, the three RGI subdivision flags (England, Scotland,
// Wales: U+1F3F4 + tag letters gbeng/gbsct/gbwls + U+E007F; any other tag sequence is removed,
// since arbitrary "flags" can carry hidden ASCII) and one ideographic variation selector directly
// after a CJK ideograph (a longer run keeps only the ideograph).
const PAGE_TEXT_RE =
  // biome-ignore lint/suspicious/noMisleadingCharacterClass: lone ZWNJ/ZWJ/selectors are matched on purpose
  /(\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F})|(\p{Ideographic})([\u{E0100}-\u{E01EF}]+)|([\p{Cc}\u2028\u2029]+)|(?:(?![\u200C\u200D\uFE0E\uFE0F])[\p{Cf}\p{Default_Ignorable_Code_Point}])+/gu;

// Runs of the kept invisibles (ZWNJ/ZWJ, U+FE0E/U+FE0F). Real text needs at most one
// presentation selector followed by one joiner between two visible characters (`🏳️‍🌈` is
// U+1F3F3 U+FE0F U+200D U+1F308; Persian and Indic text use a single ZWNJ/ZWJ), so longer runs —
// which could encode hidden bits — collapse to that. Applied after the removal pass, so removed
// characters cannot split a run.
// biome-ignore lint/suspicious/noMisleadingCharacterClass: lone joiners/selectors are matched on purpose
const KEPT_INVISIBLE_RUN_RE = /[\u200C\u200D\uFE0E\uFE0F]{2,}/g;

// The GitHub Actions runner also executes the legacy `##[command]data` syntax, and it looks for it
// anywhere in a line (not only at the start, as for `::command::`). Applied last, so removed
// invisible characters cannot reassemble the token.
// Azure Pipelines does the same with `##vso[command]`.
const LEGACY_WORKFLOW_COMMAND_RE = /##(?=(?:vso)?\[)/gi;

// Half of a surrogate pair makes `encodeURIComponent` throw (`toWellFormed` needs Node 20).
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function collapseKeptInvisibles(run: string): string {
  const selector = run[0] === "\uFE0E" || run[0] === "\uFE0F" ? (run[0] as string) : "";
  const joiner = /[\u200C\u200D]/.exec(run.slice(selector.length))?.[0] ?? "";
  return selector + joiner;
}

function cleanPageText(value: string, keepLineBreaks: boolean): string {
  return removeUnsafe(value, keepLineBreaks)
    .replace(KEPT_INVISIBLE_RUN_RE, collapseKeptInvisibles)
    .replace(LEGACY_WORKFLOW_COMMAND_RE, "## ")
    .replace(LONE_SURROGATE_RE, "\uFFFD");
}

function removeUnsafe(value: string, keepLineBreaks: boolean): string {
  return value.replace(
    PAGE_TEXT_RE,
    (
      match: string,
      flag?: string,
      ideograph?: string,
      selectors?: string,
      controls?: string,
    ): string => {
      if (flag) return flag;
      if (ideograph !== undefined && selectors !== undefined) {
        // one supplementary variation selector is a legitimate ideographic variation sequence
        return selectors.length === 2 ? match : ideograph;
      }
      if (controls !== undefined) {
        if (!keepLineBreaks) return " ";
        // keep CR/LF (the caller escapes them); every other control in the run becomes a space
        return controls.replace(/[^\r\n]+/g, " ");
      }
      return "";
    },
  );
}

/**
 * Removes control, line-separator and invisible format characters from a page-controlled string
 * (selector, React component name, file name, browser error) so it can never start a new line
 * in agent output, CI logs (GitHub `::error` workflow commands) or Markdown, form a legacy
 * `##[command]` workflow command (written as `## [command]`), send terminal escape sequences, or
 * carry hidden text. Controls become a space; invisible characters are removed.
 * Non-strings become `''`.
 */
export function toSingleLine(value: unknown): string {
  if (typeof value !== "string")
    return value === undefined || value === null ? "" : cleanPageText(String(value), false);
  return cleanPageText(value, false);
}

/**
 * Sanitizes a possibly multi-line error message that may contain page-controlled text (a browser
 * exception, a Playwright error): every line goes through {@link toSingleLine}; lines are joined
 * with `\n` (lone CR and other separators never survive).
 */
export function sanitizeErrorText(value: unknown): string {
  const text =
    typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  return text
    .split(/\r\n|[\r\n\u2028\u2029\u0085]/)
    .map((line) => toSingleLine(line).trimEnd())
    .join("\n");
}

/** `slice(0, max)` that never ends on half of a surrogate pair. */
function truncate(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
}

/**
 * Defensive re-validation of a `ReactSourceInfo` that may come from an untrusted page or a
 * hand-edited baseline JSON file: keeps only string names / finite non-negative line numbers.
 */
export function safeReactSource(source: unknown): ReactSourceInfo | undefined {
  if (!source || typeof source !== "object") return undefined;
  const raw = source as Record<string, unknown>;
  const componentName =
    typeof raw.componentName === "string" && raw.componentName.trim()
      ? truncate(toSingleLine(raw.componentName).trim(), 120)
      : "UnknownComponent";
  const fileName =
    typeof raw.fileName === "string" && raw.fileName.trim()
      ? truncate(toSingleLine(raw.fileName).trim(), 512)
      : undefined;
  const int = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;
  const lineNumber = fileName ? int(raw.lineNumber) : undefined;
  const columnNumber = fileName ? int(raw.columnNumber) : undefined;
  return {
    componentName,
    ...(fileName ? { fileName } : {}),
    ...(lineNumber !== undefined ? { lineNumber } : {}),
    ...(columnNumber !== undefined ? { columnNumber } : {}),
  };
}

/** Like {@link toSingleLine} but keeps CR/LF (for callers that escape line breaks themselves). */
export function stripControlChars(value: string): string {
  return cleanPageText(value, true);
}

const MAX_SANITIZE_DEPTH = 32;

/** Longest page-produced string kept in a report (a page can set a URL or an id of any length). */
const MAX_PAGE_STRING_CHARS = 4096;

function capPageString(text: string): string {
  return text.length <= MAX_PAGE_STRING_CHARS
    ? text
    : `${truncate(text, MAX_PAGE_STRING_CHARS - 1)}…`;
}

/**
 * Returns a copy of a page-produced value (e.g. a `LayoutReport` returned by `page.evaluate`) in
 * which every string is passed through {@link toSingleLine} and capped at 4096 characters. The page runs the audit in its own
 * JavaScript world and could replace globals such as `CSS.escape`, so selectors, messages and
 * fixes are never trusted to be free of control/escape characters. Non-JSON values are dropped.
 */
export function sanitizePageValue<T>(value: T): T {
  const walk = (input: unknown, depth: number): unknown => {
    if (typeof input === "string") return capPageString(toSingleLine(input));
    if (input === null || typeof input === "number" || typeof input === "boolean") return input;
    if (depth >= MAX_SANITIZE_DEPTH || typeof input !== "object") return undefined;
    if (Array.isArray(input)) return input.map((item) => walk(item, depth + 1));
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(input as Record<string, unknown>)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      const next = walk((input as Record<string, unknown>)[key], depth + 1);
      if (next !== undefined) out[capPageString(toSingleLine(key))] = next;
    }
    return out;
  };
  return walk(value, 0) as T;
}

/** Removes `user:password@` from a URL that will be printed, returned or written to a file. */
export function redactUrlCredentials(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) return url;
    parsed.username = "";
    parsed.password = "";
    return parsed.href;
  } catch {
    // Not a URL (e.g. a raw `/` in the password): drop everything up to the last `@`.
    // (No regex: `://.*@` takes quadratic time on a long text without `@`.)
    const start = url.indexOf("://") + 3;
    const at = url.lastIndexOf("@");
    return start >= 3 && at >= start ? url.slice(0, start) + url.slice(at + 1) : url;
  }
}

/** Removes `user:password@` from every (valid, normalized) URL quoted in an error message. */
export function redactCredentialsInText(text: string): string {
  // `'` is legal in a normalized password; quotes, spaces and slashes are always encoded there.
  return text.replace(/(:\/\/)[^\s/?#\\"`<>]{1,2048}@/g, "$1");
}
