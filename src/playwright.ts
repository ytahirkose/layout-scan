import { formatForAgent } from './core/agent-format';
import { evaluatePageWithPageLike } from './core/page-audit';
import type { LayoutReport, PageLike, PlaywrightAuditOptions } from './types';

/**
 * Evaluates layout geometry, stacking contexts, sticky blockers, horizontal overflow,
 * and real Chromium `PerformanceObserver('layout-shift')` CLS directly inside a Playwright
 * or Puppeteer `Page` without requiring `layout-scan` to be bundled inside the target app.
 */
export async function auditPageLayout(
  page: PageLike,
  options: PlaywrightAuditOptions = {},
): Promise<LayoutReport> {
  return evaluatePageWithPageLike(page, options);
}

/**
 * Runs `auditPageLayout(page, options)` and throws a structured, agent-ready `Error`
 * if any enabled failure category violates its threshold.
 */
export async function expectNoLayoutBugs(
  page: PageLike,
  options: PlaywrightAuditOptions = {},
): Promise<LayoutReport> {
  const report = await auditPageLayout(page, options);
  const failOn = options.failOn ?? {};
  const maxCls = options.maxCls ?? 0.1;

  const checkOverflow = failOn.overflow !== false;
  const checkSticky = failOn.sticky !== false;
  const checkStacking = failOn.stacking !== false;
  const checkCls = failOn.cls !== false;

  const hasOverflowFailure = checkOverflow && report.overflow.length > 0;
  const hasStickyFailure = checkSticky && report.sticky.length > 0;
  const hasStackingFailure = checkStacking && report.stacking.length > 0;
  const hasClsFailure =
    checkCls &&
    (maxCls === 0 ? report.clsTotal > 0 : report.clsTotal > maxCls);

  if (hasOverflowFailure || hasStickyFailure || hasStackingFailure || hasClsFailure) {
    throw new Error(`Layout bugs detected:\n\n${formatForAgent(report)}`);
  }

  return report;
}

export type { LayoutReport, PageLike, PlaywrightAuditOptions } from './types';
