import { sanitizeErrorText, sanitizePageValue } from './text-safety';
import engineSource from 'virtual:layout-scan-engine-source';
import type { PageAuditInput } from './engine';
import type { LayoutReport, PageLike, PlaywrightAuditOptions } from '../types';

export type { PageAuditInput };

/** Global name assigned by the build-time IIFE bundle of `createLayoutEngine` (see scripts/engine-source.mjs). */
const ENGINE_GLOBAL_NAME = '__layoutScanEngineModule';

/** Default DOM traversal depth for page audits. */
export const DEFAULT_PAGE_AUDIT_MAX_DEPTH = 200;

let cachedBrowserEvaluator:
  | ((input: PageAuditInput) => Promise<LayoutReport>)
  | null = null;

function buildEvaluatorBody(): string {
  if (
    typeof engineSource !== 'string' ||
    !engineSource.includes(ENGINE_GLOBAL_NAME) ||
    !engineSource.includes('auditPageInBrowser')
  ) {
    throw new Error(
      '[layout-scan] The prebuilt browser audit engine is missing or corrupted. Reinstall `layout-scan` (and do not post-process its dist files).',
    );
  }
  return `${engineSource}\nreturn ${ENGINE_GLOBAL_NAME}.createLayoutEngine().auditPageInBrowser(input);`;
}

/**
 * Returns a 100% self-contained browser evaluation function built from a build-time IIFE bundle
 * of `createLayoutEngine`, so Playwright/Puppeteer `page.evaluate(fn, arg)` and CDP
 * `Runtime.evaluate` share the exact single-source detector engine. Because the browser code is
 * a prebuilt string, it is immune to consumer minification or coverage instrumentation of
 * `layout-scan`'s own module code.
 */
export function getBrowserPageEvaluator(): (
  input: PageAuditInput,
) => Promise<LayoutReport> {
  if (cachedBrowserEvaluator) {
    return cachedBrowserEvaluator;
  }

  let fn: (input: PageAuditInput) => Promise<LayoutReport>;
  try {
    fn = new Function('input', buildEvaluatorBody()) as (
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
        if (typeof error.stack === 'string') error.stack = sanitizeErrorText(error.stack);
      } catch {
        throw new Error(sanitizeErrorText(String(error.message)));
      }
      throw error;
    }
    throw new Error(sanitizeErrorText(String(error)));
  }
  const report = sanitizePageValue(raw);

  if (!report || typeof report !== 'object' || !Array.isArray(report.overflow)) {
    throw new Error('[layout-scan] Browser evaluation returned an invalid layout report.');
  }

  if ((!report.url || report.url === 'about:blank') && typeof page.url === 'function') {
    const pageUrl = page.url();
    if (pageUrl) {
      report.url = pageUrl;
    }
  }

  return report;
}
