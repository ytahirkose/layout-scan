import { formatForAgent } from './core/agent-format';
import {
  compareWithBaseline,
  parseBaselineReports,
  type BaselineCompareOptions,
  type BaselineVerdict,
} from './core/baseline';
import {
  formatGitHubAnnotations,
  type GitHubAnnotationsOptions,
} from './core/github-annotations';
import { evaluatePageWithPageLike } from './core/page-audit';
import { formatGitHubPrComment, type GitHubPrCommentOptions } from './core/pr-comment';
import {
  countBlockingIssues,
  isLayoutReportFailing,
  type LayoutVerdictOptions,
} from './core/verdict';
import {
  buildAnnotationOverlayInput,
  injectAnnotationOverlayInBrowser,
  removeAnnotationOverlayInBrowser,
} from './core/screenshot-overlay';
import type {
  LayoutReport,
  PageLike,
  PageScreenshotOptions,
  PlaywrightAuditOptions,
} from './types';

/** Findings listed per category in `expectNoLayoutBugs` failure messages. */
const EXPECT_MESSAGE_MAX_PER_CATEGORY = 25;

/**
 * Configuration options for `captureAnnotatedScreenshot`.
 */
export interface CaptureAnnotatedScreenshotOptions {
  /** Capture the full scrollable page instead of only the current viewport. */
  fullPage?: boolean;
  /** Remove the injected annotation overlay after taking the screenshot. Defaults to `true`. */
  cleanup?: boolean;
}

/**
 * Evaluates layout geometry, stacking contexts, sticky blockers, horizontal overflow,
 * and real Chromium `PerformanceObserver('layout-shift')` CLS directly inside a Playwright
 * or Puppeteer `Page` without requiring `layout-scan` to be bundled inside the target app.
 *
 * Never throws on layout bugs (`maxCls` / `failOn` are ignored here): pass the report to
 * `isLayoutReportFailing(report, { maxCls })` for a verdict, or use `expectNoLayoutBugs`.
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
  const verdictOptions: LayoutVerdictOptions = {
    maxCls: options.maxCls ?? 0.1,
    failOn: options.failOn ?? {},
  };

  if (isLayoutReportFailing(report, verdictOptions)) {
    // Cap the listing so huge pages do not produce multi-megabyte test failure messages.
    throw new Error(
      `Layout bugs detected:\n\n${formatForAgent(report, { maxPerCategory: EXPECT_MESSAGE_MAX_PER_CATEGORY })}`,
    );
  }

  return report;
}

/**
 * Injects numbered highlight overlays for overflow (`#ef4444`), sticky blockers (`#f59e0b`),
 * and stacking traps (`#8b5cf6`), captures a PNG screenshot via `page.screenshot(...)`,
 * and removes the overlay container afterward (`cleanup !== false`).
 * Returns `null` cleanly if `page.screenshot` is not available.
 */
export async function captureAnnotatedScreenshot(
  page: PageLike,
  report: LayoutReport,
  outputPath?: string,
  options: CaptureAnnotatedScreenshotOptions = {},
): Promise<Uint8Array | null> {
  if (typeof page.screenshot !== 'function') {
    return null;
  }

  const overlayInput = buildAnnotationOverlayInput(report, Boolean(options.fullPage));
  await page.evaluate(injectAnnotationOverlayInBrowser, overlayInput);

  try {
    const screenshotOptions: PageScreenshotOptions = { type: 'png' };
    if (outputPath) {
      screenshotOptions.path = outputPath;
    }
    if (options.fullPage !== undefined) {
      screenshotOptions.fullPage = options.fullPage;
    }

    const rawBytes = await page.screenshot(screenshotOptions);
    if (!rawBytes) {
      return null;
    }
    return rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  } finally {
    if (options.cleanup !== false) {
      await page
        .evaluate(removeAnnotationOverlayInBrowser, overlayInput.overlayId)
        .catch(() => undefined);
    }
  }
}

export {
  compareWithBaseline,
  countBlockingIssues,
  formatGitHubAnnotations,
  formatGitHubPrComment,
  isLayoutReportFailing,
  parseBaselineReports,
};
export type {
  BaselineCompareOptions,
  BaselineVerdict,
  GitHubAnnotationsOptions,
  GitHubPrCommentOptions,
  LayoutVerdictOptions,
};
export type {
  LayoutReport,
  PageLike,
  PageScreenshotOptions,
  PlaywrightAuditOptions,
} from './types';
