import { redactUrlCredentials } from "../core/text-safety";
import type { ViewportSpec } from "./types";
import { DESKTOP_VIEWPORT, MOBILE_VIEWPORT, parseViewportSpec } from "./viewports";

/** Upper bound for `check --wait-cls` (the in-page audit evaluation timeout grows with it). */
const MAX_CLI_WAIT_FOR_CLS_MS = 120_000;

/**
 * Cheap Node-side syntax check for user-supplied ignore selectors so obvious typos fail before
 * a browser starts (the browser's `querySelector` stays the authority). Returns an error or `null`.
 */
export function checkSelectorSyntax(selector: string): string | null {
  const trimmed = selector.trim();
  if (!trimmed) return "empty selector";
  const closers: Record<string, string> = { ")": "(", "]": "[" };
  const stack: string[] = [];
  let quote: string | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] as string;
    if (ch === "\\") {
      if (i === trimmed.length - 1) return "ends with a lone backslash";
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\n") return "unterminated string";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{" || ch === "}" || ch === ";")
      return `unexpected "${ch}" (a selector, not a CSS rule)`;
    else if (ch === "(" || ch === "[") stack.push(ch);
    else if (ch === ")" || ch === "]") {
      if (stack.pop() !== closers[ch]) return `unbalanced "${ch}"`;
    }
  }
  if (quote) return "unterminated string";
  if (stack.length > 0) return `unclosed "${stack[stack.length - 1]}"`;
  if (/^[,>+~]|[,>+~]$/.test(trimmed)) return "starts or ends with a combinator or comma";
  if (/,\s*,/.test(trimmed.replace(/"[^"]*"|'[^']*'/g, '""'))) return "empty selector in a list";
  return null;
}

export type CheckOutputFormat = "agent" | "json" | "pr-comment" | "sarif" | "github";

/** Parsed options of `layout-scan check`. */
export interface CheckArgs {
  url: string;
  viewports: ViewportSpec[];
  maxCls: number;
  waitForClsMs: number;
  checkA11y: boolean;
  format: CheckOutputFormat;
  screenshotPath?: string;
  screenshotUrl?: string;
  outputPath?: string;
  ignoreSelectors: string[];
  baselinePath?: string;
  updateBaseline: boolean;
  maxPerCategory?: number;
  allowHttpErrors: boolean;
  help?: boolean;
}

export function parseCheckArgs(
  argv: string[],
): ({ ok: true } & CheckArgs) | { ok: false; error: string } {
  let url: string | undefined;
  let mobile = false;
  let desktop = false;
  let maxCls = 0.1;
  let waitForClsMs = 250;
  let checkA11y = false;
  let format: CheckOutputFormat | undefined;
  let screenshotPath: string | undefined;
  let screenshotUrl: string | undefined;
  let outputPath: string | undefined;
  const customViewports: ViewportSpec[] = [];
  const ignoreSelectors: string[] = [];
  let baselinePath: string | undefined;
  let updateBaseline = false;
  let maxPerCategory: number | undefined;
  let allowHttpErrors = false;

  const readValue = (
    arg: string,
    flag: string,
    index: number,
  ): { value: string | undefined; nextIndex: number } => {
    if (arg.startsWith(`${flag}=`)) {
      return { value: arg.slice(flag.length + 1), nextIndex: index };
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      return { value: undefined, nextIndex: index };
    }
    return { value: next, nextIndex: index + 1 };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--help" || arg === "-h") {
      return {
        ok: true,
        help: true,
        url: "",
        viewports: [],
        maxCls,
        waitForClsMs,
        checkA11y,
        format: "agent",
        ignoreSelectors,
        updateBaseline,
        allowHttpErrors,
      };
    } else if (arg === "--allow-http-errors") {
      allowHttpErrors = true;
    } else if (arg === "--mobile") {
      mobile = true;
    } else if (arg === "--desktop") {
      desktop = true;
    } else if (arg === "--check-a11y") {
      checkA11y = true;
    } else if (arg === "--json") {
      // `--pr-comment` wins over `--json`, in either order.
      if (format !== "pr-comment") format = "json";
    } else if (arg === "--pr-comment") {
      format = "pr-comment";
    } else if (arg === "--format" || arg.startsWith("--format=")) {
      const raw = arg.includes("=") ? arg.slice("--format=".length) : argv[++i];
      const normalized = raw?.trim();
      if (
        normalized !== "agent" &&
        normalized !== "json" &&
        normalized !== "pr-comment" &&
        normalized !== "sarif" &&
        normalized !== "github"
      ) {
        return {
          ok: false,
          error: `Invalid --format value: ${String(raw ?? "")} (expected agent, json, pr-comment, sarif, or github)`,
        };
      }
      format = normalized;
    } else if (arg === "--screenshot-url" || arg.startsWith("--screenshot-url=")) {
      const { value, nextIndex } = readValue(arg, "--screenshot-url", i);
      i = nextIndex;
      if (!value?.trim()) {
        return { ok: false, error: "Missing URL for --screenshot-url." };
      }
      screenshotUrl = value.trim();
    } else if (arg === "--output" || arg === "-o" || arg.startsWith("--output=")) {
      const { value, nextIndex } = readValue(arg, arg === "-o" ? "-o" : "--output", i);
      i = nextIndex;
      if (!value?.trim()) {
        return { ok: false, error: "Missing file path for --output." };
      }
      outputPath = value.trim();
    } else if (arg === "--screenshot" || arg.startsWith("--screenshot=")) {
      const raw = arg.includes("=") ? arg.slice("--screenshot=".length) : argv[++i];
      if (!raw?.trim() || (!arg.includes("=") && raw.startsWith("--"))) {
        return { ok: false, error: "Missing file path for --screenshot." };
      }
      screenshotPath = raw.trim();
    } else if (arg === "--max-cls" || arg.startsWith("--max-cls=")) {
      const raw = arg.includes("=") ? arg.slice("--max-cls=".length) : argv[++i];
      const num = Number(raw);
      if (!raw || !Number.isFinite(num) || num < 0) {
        return { ok: false, error: `Invalid --max-cls value: ${String(raw ?? "")}` };
      }
      maxCls = num;
    } else if (arg === "--wait-cls" || arg.startsWith("--wait-cls=")) {
      const raw = arg.includes("=") ? arg.slice("--wait-cls=".length) : argv[++i];
      const num = Number(raw);
      if (!raw || !Number.isFinite(num) || num < 0 || num > MAX_CLI_WAIT_FOR_CLS_MS) {
        return {
          ok: false,
          error: `Invalid --wait-cls value: ${String(raw ?? "")} (expected 0..${MAX_CLI_WAIT_FOR_CLS_MS} ms)`,
        };
      }
      waitForClsMs = num;
    } else if (arg === "--viewport" || arg.startsWith("--viewport=")) {
      const { value, nextIndex } = readValue(arg, "--viewport", i);
      i = nextIndex;
      const tokens = (value ?? "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      if (tokens.length === 0) {
        return { ok: false, error: "Missing value for --viewport (e.g. --viewport 390x844)." };
      }
      for (const token of tokens) {
        const spec = parseViewportSpec(token);
        if (!spec) {
          return {
            ok: false,
            error: `Invalid --viewport value: ${token} (expected <width>x<height> between 100 and 10000px, mobile, or desktop)`,
          };
        }
        if (!customViewports.some((v) => v.width === spec.width && v.height === spec.height)) {
          customViewports.push(spec);
        }
      }
    } else if (arg === "--ignore" || arg.startsWith("--ignore=")) {
      const { value, nextIndex } = readValue(arg, "--ignore", i);
      i = nextIndex;
      if (!value?.trim()) {
        return { ok: false, error: "Missing CSS selector for --ignore." };
      }
      const selectorError = checkSelectorSyntax(value.trim());
      if (selectorError) {
        return {
          ok: false,
          error: `Invalid --ignore selector ${JSON.stringify(value.trim())}: ${selectorError}`,
        };
      }
      ignoreSelectors.push(value.trim());
    } else if (arg === "--baseline" || arg.startsWith("--baseline=")) {
      const { value, nextIndex } = readValue(arg, "--baseline", i);
      i = nextIndex;
      if (!value?.trim()) {
        return { ok: false, error: "Missing file path for --baseline." };
      }
      baselinePath = value.trim();
    } else if (arg === "--update-baseline") {
      updateBaseline = true;
    } else if (arg === "--max-per-category" || arg.startsWith("--max-per-category=")) {
      const { value, nextIndex } = readValue(arg, "--max-per-category", i);
      i = nextIndex;
      const num = Number(value);
      if (!value || !Number.isInteger(num) || num < 1) {
        return {
          ok: false,
          error: `Invalid --max-per-category value: ${String(value ?? "")} (expected an integer >= 1)`,
        };
      }
      maxPerCategory = num;
    } else if (arg.startsWith("-")) {
      return { ok: false, error: `Unknown check option: ${arg}` };
    } else if (!url) {
      url = arg;
    } else {
      return { ok: false, error: `Unexpected argument: ${redactUrlCredentials(arg)}` };
    }
  }

  if (!url) {
    return { ok: false, error: "Missing target URL. Usage: layout-scan check <url>" };
  }

  if (updateBaseline && !baselinePath) {
    return { ok: false, error: "--update-baseline requires --baseline <file>." };
  }

  const viewports: ViewportSpec[] = [];
  if (customViewports.length > 0) {
    if (mobile) viewports.push(MOBILE_VIEWPORT);
    if (desktop) viewports.push(DESKTOP_VIEWPORT);
    for (const spec of customViewports) {
      if (!viewports.some((v) => v.width === spec.width && v.height === spec.height)) {
        viewports.push(spec);
      }
    }
  } else if (mobile && !desktop) {
    viewports.push(MOBILE_VIEWPORT);
  } else if (desktop && !mobile) {
    viewports.push(DESKTOP_VIEWPORT);
  } else {
    viewports.push(MOBILE_VIEWPORT, DESKTOP_VIEWPORT);
  }

  return {
    ok: true,
    url,
    viewports,
    maxCls,
    waitForClsMs,
    checkA11y,
    format: format ?? "agent",
    screenshotPath,
    screenshotUrl,
    outputPath,
    ignoreSelectors,
    baselinePath,
    updateBaseline,
    ...(maxPerCategory !== undefined ? { maxPerCategory } : {}),
    allowHttpErrors,
  };
}
