import { createLayoutEngine, type PageAuditInput } from './engine';
import type { LayoutReport, PageLike, PlaywrightAuditOptions } from '../types';

export type { PageAuditInput };

let cachedBrowserEvaluator:
  | ((input: PageAuditInput) => Promise<LayoutReport>)
  | null = null;

/**
 * Returns a 100% self-contained browser evaluation function compiled from `createLayoutEngine`
 * so Playwright/Puppeteer `page.evaluate(fn, arg)` and CDP `Runtime.evaluate` share the exact
 * single-source detector engine with zero copy-paste drift.
 */
export function getBrowserPageEvaluator(): (
  input: PageAuditInput,
) => Promise<LayoutReport> {
  if (cachedBrowserEvaluator) {
    return cachedBrowserEvaluator;
  }

  try {
    const engineSource = createLayoutEngine.toString();
    const fn = new Function(
      'input',
      `const createLayoutEngine = ${engineSource}; return createLayoutEngine().auditPageInBrowser(input);`,
    ) as (input: PageAuditInput) => Promise<LayoutReport>;
    cachedBrowserEvaluator = fn;
    return fn;
  } catch {
    const fallback = (input: PageAuditInput) =>
      createLayoutEngine().auditPageInBrowser(input);
    cachedBrowserEvaluator = fallback;
    return fallback;
  }
}

/**
 * Builds a self-contained JavaScript expression suitable for Chrome DevTools Protocol
 * `Runtime.evaluate({ expression, awaitPromise: true, returnByValue: true })`.
 */
export function getBrowserAuditExpression(input: PageAuditInput): string {
  const evaluator = getBrowserPageEvaluator();
  return `(${evaluator.toString()})(${JSON.stringify(input)})`;
}

/**
 * Evaluates a page via a Playwright/Puppeteer-compatible `PageLike` instance using the
 * shared self-contained browser evaluator.
 */
export async function evaluatePageWithPageLike(
  page: PageLike,
  options: PlaywrightAuditOptions = {},
): Promise<LayoutReport> {
  const input: PageAuditInput = {
    overflowTolerance: options.overflowTolerance ?? 1,
    minZIndexThreshold: options.minZIndexThreshold ?? 50,
    maxDepth: options.maxDepth ?? 50,
    waitForClsMs: options.waitForClsMs ?? 0,
  };

  const evaluator = getBrowserPageEvaluator();
  const report = await page.evaluate(evaluator, input);

  if ((!report.url || report.url === 'about:blank') && typeof page.url === 'function') {
    const pageUrl = page.url();
    if (pageUrl) {
      report.url = pageUrl;
    }
  }

  return report;
}
