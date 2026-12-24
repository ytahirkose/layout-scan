import engineSource from "virtual:layout-scan-engine-source";
import type { LayoutReport, PageLike, PlaywrightAuditOptions } from "../types";
import type { PageAuditInput } from "./engine/audit-page";
import {
  redactUrlCredentials,
  sanitizeErrorText,
  sanitizePageValue,
  toSingleLine,
} from "./text-safety";

export type { PageAuditInput };

/** Global name assigned by the build-time IIFE bundle of `./engine` (see scripts/engine-source.mjs). */
const ENGINE_GLOBAL_NAME = "__layoutScanEngineModule";

/** Default DOM traversal depth for page audits. */
export const DEFAULT_PAGE_AUDIT_MAX_DEPTH = 200;

let cachedBrowserEvaluator: ((input: PageAuditInput) => Promise<LayoutReport>) | null = null;

function buildEvaluatorBody(): string {
  if (
    typeof engineSource !== "string" ||
    !engineSource.includes(ENGINE_GLOBAL_NAME) ||
    !engineSource.includes("auditPageInBrowser")
  ) {
    throw new Error(
      "[layout-scan] The prebuilt browser audit engine is missing or corrupted. Reinstall `layout-scan` (and do not post-process its dist files).",
    );
  }
  return `${engineSource}\nreturn ${ENGINE_GLOBAL_NAME}.auditPageInBrowser(input);`;
}

/**
 * Returns a 100% self-contained browser evaluation function built from a build-time IIFE bundle
 * of `./engine`, so Playwright/Puppeteer `page.evaluate(fn, arg)` and CDP
 * `Runtime.evaluate` share the exact single-source detector engine. Because the browser code is
 * a prebuilt string, it is immune to consumer minification or coverage instrumentation of
 * `layout-scan`'s own module code.
 */
export function getBrowserPageEvaluator(): (input: PageAuditInput) => Promise<LayoutReport> {
  if (cachedBrowserEvaluator) {
    return cachedBrowserEvaluator;
  }

  let fn: (input: PageAuditInput) => Promise<LayoutReport>;
  try {
    fn = new Function("input", buildEvaluatorBody()) as (
      input: PageAuditInput,
    ) => Promise<LayoutReport>;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(
      `[layout-scan] Failed to compile the browser audit evaluator (${msg}). If your runtime forbids \`new Function\` (e.g. --disallow-code-generation-from-strings), use the CDP expression from getBrowserAuditExpression().`,
    );
  }
  cachedBrowserEvaluator = fn;
  return fn;
}

/**
 * Builds a self-contained JavaScript expression suitable for Chrome DevTools Protocol
 * `Runtime.evaluate({ expression, awaitPromise: true, returnByValue: true })`.
 */
export function getBrowserAuditExpression(input: PageAuditInput): string {
  return `(async function (input) {\n${buildEvaluatorBody()}\n})(${JSON.stringify(input)})`;
}

/**
 * Normalizes `PlaywrightAuditOptions` into the serializable browser audit input.
 */
export function toPageAuditInput(options: PlaywrightAuditOptions = {}): PageAuditInput {
  return {
    overflowTolerance: options.overflowTolerance ?? 1,
    minZIndexThreshold: options.minZIndexThreshold ?? 50,
    maxDepth: options.maxDepth ?? DEFAULT_PAGE_AUDIT_MAX_DEPTH,
    waitForClsMs: options.waitForClsMs ?? 0,
    ...(options.checkTouchTargets !== undefined
      ? { checkTouchTargets: options.checkTouchTargets }
      : {}),
    ...(options.checkContrast !== undefined ? { checkContrast: options.checkContrast } : {}),
    ...(options.minTouchTargetPx !== undefined
      ? { minTouchTargetPx: options.minTouchTargetPx }
      : {}),
    ...(Array.isArray(options.ignoreSelectors) && options.ignoreSelectors.length > 0
      ? { ignoreSelectors: [...options.ignoreSelectors] }
      : {}),
  };
}

/** Expected type of a field; a trailing `?` marks an optional one. */
type FieldType = "string" | "number" | "string?" | "number?" | "boolean?";
type Shape = { [key: string]: FieldType | Shape | [Shape] };

const TEXT = { message: "string", suggestedFix: "string" } as const;
const RECT = { x: "number", y: "number", width: "number", height: "number" } as const;

/** Every field that a formatter, the diff or the overlay reads. Keep in sync with `src/types.ts`. */
const ISSUE_SHAPES = {
  overflow: {
    ...TEXT,
    selector: "string",
    kind: "string?",
    direction: "string",
    overflowPx: "number",
    viewportWidth: "number",
    rect: { left: "number", right: "number", width: "number" },
  },
  sticky: {
    ...TEXT,
    selector: "string",
    reason: "string",
    blockingSelector: "string?",
    overflowProperty: "string?",
    overflowValue: "string?",
  },
  stacking: {
    ...TEXT,
    selector: "string",
    severity: "string?",
    zIndex: "number",
    trappedBySelector: "string",
    trappedByReason: "string",
    trappedByProperty: "string",
    trappedByValue: "string",
    trappedByZIndex: "string",
    competitorSelector: "string?",
    // here `zIndex` is the computed CSS value, e.g. 'auto'
    stackingChain: [
      {
        selector: "string",
        zIndex: "string",
        reason: "string",
        property: "string",
        value: "string",
      },
    ],
  },
  cls: {
    ...TEXT,
    value: "number",
    startTime: "number",
    sources: [
      { selector: "string", dx: "number", dy: "number", previousRect: RECT, currentRect: RECT },
    ],
  },
  touchTargets: {
    ...TEXT,
    selector: "string",
    severity: "string",
    width: "number",
    height: "number",
    minRequired: "number",
    crowded: "boolean?",
    spacingException: "boolean?",
    nearestNeighborSelector: "string?",
    nearestNeighborGapPx: "number?",
  },
  contrast: {
    ...TEXT,
    selector: "string",
    foregroundColor: "string",
    backgroundColor: "string",
    suggestedColor: "string",
    contrastRatio: "number",
    requiredRatio: "number",
    fontSizePx: "number",
    isLargeText: "boolean?",
    textSample: "string?",
  },
} satisfies Record<string, Shape>;

/** Lists that `LayoutReport` declares optional (reports of 1.3 and custom `PageLike` objects). */
const OPTIONAL_LISTS = ["touchTargets", "contrast"];

const REPORT_SHAPE: Shape = {
  url: "string",
  timestamp: "number",
  viewport: { width: "number", height: "number" },
  clsTotal: "number",
  totalIssues: "number",
  omittedContentOverflows: "number?",
  ...Object.fromEntries(Object.entries(ISSUE_SHAPES).map(([name, shape]) => [name, [shape]])),
};

function matchesShape(value: unknown, shape: FieldType | Shape | [Shape]): boolean {
  if (typeof shape === "string") {
    if (shape.endsWith("?")) {
      if (value === undefined) return true;
      return matchesShape(value, shape.slice(0, -1) as FieldType);
    }
    return shape === "number" ? Number.isFinite(value) : typeof value === shape;
  }
  if (Array.isArray(shape)) {
    return Array.isArray(value) && value.every((item) => matchesShape(item, shape[0]));
  }
  if (!value || typeof value !== "object") return false;
  return Object.entries(shape).every(([key, type]) =>
    matchesShape((value as Record<string, unknown>)[key], type),
  );
}

/**
 * Turns the raw value returned by the in-page audit into a trusted `LayoutReport`: strings are
 * sanitized and capped, unknown top-level keys are dropped and every field is checked against its
 * type. The page runs the audit in its own JavaScript world (it can redefine `clientWidth` to
 * return a string of Markdown, for example), so nothing is trusted before this check. Used by the
 * Playwright and the CDP path.
 */
export function toTrustedReport(raw: unknown): LayoutReport {
  const report = sanitizePageValue(raw);
  const withLists =
    report && typeof report === "object"
      ? { ...Object.fromEntries(OPTIONAL_LISTS.map((name) => [name, []])), ...report }
      : report;
  if (!matchesShape(withLists, REPORT_SHAPE)) {
    throw new Error("[layout-scan] Browser evaluation returned an invalid layout report.");
  }
  return Object.fromEntries(
    Object.entries(report as object).filter(([key]) => Object.hasOwn(REPORT_SHAPE, key)),
  ) as unknown as LayoutReport;
}

/**
 * Evaluates a page via a Playwright/Puppeteer-compatible `PageLike` instance using the
 * shared self-contained browser evaluator.
 */
export async function evaluatePageWithPageLike(
  page: PageLike,
  options: PlaywrightAuditOptions = {},
): Promise<LayoutReport> {
  const input = toPageAuditInput(options);

  const evaluator = getBrowserPageEvaluator();
  // The page controls its own JS world (it can replace `CSS.escape` etc.): never trust its strings.
  let raw: LayoutReport;
  try {
    raw = await page.evaluate(evaluator, input);
  } catch (error) {
    // A hostile page can throw arbitrary text (ANSI/OSC escapes, bidi, hidden tag characters)
    // from inside the audit: clean the message and stack, keep the error object and its class.
    if (error instanceof Error) {
      try {
        error.message = sanitizeErrorText(error.message);
        if (typeof error.stack === "string") error.stack = sanitizeErrorText(error.stack);
      } catch {
        throw new Error(sanitizeErrorText(String(error.message)));
      }
      throw error;
    }
    throw new Error(sanitizeErrorText(String(error)));
  }
  const report = toTrustedReport(raw);

  if ((!report.url || report.url === "about:blank") && typeof page.url === "function") {
    const pageUrl = page.url();
    if (pageUrl) {
      report.url = redactUrlCredentials(toSingleLine(pageUrl));
    }
  }

  return report;
}
