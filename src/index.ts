import { formatForAgent, type FormatForAgentOptions } from './core/agent-format';
import {
  formatAgentSnapshot,
  type AgentSnapshot,
  type AgentSnapshotCategory,
  type AgentSnapshotIssueItem,
  type AgentSnapshotOptions,
} from './core/agent-snapshot';
import {
  diffLayoutReports,
  diffLayoutReportsByViewport,
  formatDiffForAgent,
  type DiffCategoryResult,
  type DiffLayoutReportsOptions,
  type LayoutReportDiff,
  type LayoutReportSetDiff,
} from './core/diff';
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
import { formatGitHubPrComment, type GitHubPrCommentOptions } from './core/pr-comment';
import {
  formatSarif,
  type FormatSarifOptions,
  type SarifLevel,
  type SarifLocation,
  type SarifLog,
  type SarifMessage,
  type SarifResult,
  type SarifRule,
  type SarifRuleId,
  type SarifRun,
} from './core/sarif';
import {
  extractReactSource,
  getSelectorPath,
  isBrowser,
  isIgnoredElement,
  isVisibleElement,
} from './core/dom';
import { layoutEngine } from './core/engine';
import { computeClsScore, observeLayoutShifts } from './detectors/cls';
import { findLowContrastElements } from './detectors/contrast';
import { findOverflowElements } from './detectors/overflow';
import {
  diagnoseStackingContext,
  findTrappedZIndexElements,
  getStackingContextReason,
} from './detectors/stacking';
import { findBrokenSticky } from './detectors/sticky';
import { findSmallTouchTargets } from './detectors/touch-target';
import { mountHud } from './overlay/hud';
import {
  countBlockingIssues,
  isLayoutReportFailing,
  type LayoutVerdictOptions,
} from './core/verdict';
import type { ClsIssue, LayoutReport, LayoutScanOptions } from './types';

let activeCleanup: (() => void) | null = null;

function buildReport(
  options: LayoutScanOptions,
  clsHistory: ClsIssue[],
): LayoutReport {
  return layoutEngine.scanLayoutSync(options, clsHistory, true);
}

/**
 * Performs a synchronous single-pass layout audit in the browser (SSR-safe),
 * reusing per-scan `WeakMap` style/rect caches.
 */
export function scanLayout(options: LayoutScanOptions = {}): LayoutReport {
  const report = buildReport(options, []);
  options.onReport?.(report);
  return report;
}

/**
 * Starts continuous layout scanning in the browser: mounts the isolated Shadow DOM HUD,
 * observes CLS shifts via `PerformanceObserver` (rAF-throttled), rescans on resize,
 * and returns a cleanup function.
 */
export function startLayoutScan(options: LayoutScanOptions = {}): () => void {
  if (!isBrowser()) {
    return () => {};
  }

  stopLayoutScan();

  const clsHistory: ClsIssue[] = [];
  const pendingClsShifts: ClsIssue[] = [];
  let clsRafId: number | null = null;
  let clsFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  let report = buildReport(options, clsHistory);
  options.onReport?.(report);

  let hud =
    options.overlay === false
      ? null
      : mountHud(report, {
          onRescan: () => {
            report = buildReport(options, clsHistory);
            options.onReport?.(report);
            return report;
          },
          onClose: () => {
            stopLayoutScan();
          },
        });

  const refresh = () => {
    if (disposed) return;
    report = buildReport(options, clsHistory);
    hud?.update(report);
    options.onReport?.(report);
  };

  const flushClsBatch = () => {
    clsRafId = null;
    clsFallbackTimer = null;
    if (disposed || pendingClsShifts.length === 0) return;
    const batch = pendingClsShifts.splice(0, pendingClsShifts.length);
    report = buildReport(options, clsHistory);
    hud?.update(report);
    options.onReport?.(report);
    for (const shift of batch) {
      if (disposed) break;
      options.onClsShift?.(shift, report);
    }
  };

  const scheduleClsRefresh = () => {
    if (clsRafId !== null || clsFallbackTimer !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      clsRafId = requestAnimationFrame(flushClsBatch);
    } else {
      clsFallbackTimer = setTimeout(flushClsBatch, 16);
    }
  };

  const stopCls =
    options.trackCls === false
      ? () => {}
      : observeLayoutShifts((shift) => {
          clsHistory.push(shift);
          pendingClsShifts.push(shift);
          scheduleClsRefresh();
        });

  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  const onResize = () => {
    if (resizeTimer) {
      clearTimeout(resizeTimer);
      resizeTimer = null;
    }
    resizeTimer = setTimeout(refresh, 120);
  };

  window.addEventListener('resize', onResize);

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener('resize', onResize);
    if (resizeTimer) {
      clearTimeout(resizeTimer);
      resizeTimer = null;
    }
    if (clsRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(clsRafId);
      clsRafId = null;
    }
    if (clsFallbackTimer !== null) {
      clearTimeout(clsFallbackTimer);
      clsFallbackTimer = null;
    }
    stopCls();
    hud?.destroy();
    hud = null;
    if (activeCleanup === cleanup) {
      activeCleanup = null;
    }
  };

  activeCleanup = cleanup;
  return cleanup;
}

/**
 * Stops and tears down the currently active `startLayoutScan` session, if any.
 */
export function stopLayoutScan(): void {
  if (activeCleanup) {
    const fn = activeCleanup;
    activeCleanup = null;
    fn();
  }
}

export {
  compareWithBaseline,
  countBlockingIssues,
  isLayoutReportFailing,
  computeClsScore,
  diagnoseStackingContext,
  diffLayoutReports,
  diffLayoutReportsByViewport,
  extractReactSource,
  findBrokenSticky,
  findLowContrastElements,
  findOverflowElements,
  findSmallTouchTargets,
  findTrappedZIndexElements,
  formatAgentSnapshot,
  formatDiffForAgent,
  formatForAgent,
  formatGitHubAnnotations,
  formatGitHubPrComment,
  formatSarif,
  getSelectorPath,
  getStackingContextReason,
  isBrowser,
  isIgnoredElement,
  isVisibleElement,
  observeLayoutShifts,
  parseBaselineReports,
};

export type {
  AgentSnapshot,
  AgentSnapshotCategory,
  AgentSnapshotIssueItem,
  AgentSnapshotOptions,
  BaselineCompareOptions,
  BaselineVerdict,
  DiffCategoryResult,
  DiffLayoutReportsOptions,
  FormatForAgentOptions,
  FormatSarifOptions,
  GitHubAnnotationsOptions,
  GitHubPrCommentOptions,
  LayoutReportDiff,
  LayoutReportSetDiff,
  LayoutVerdictOptions,
  SarifLevel,
  SarifLocation,
  SarifLog,
  SarifMessage,
  SarifResult,
  SarifRule,
  SarifRuleId,
  SarifRun,
};

export type {
  ClsIssue,
  ClsRectSnapshot,
  ClsSourceInfo,
  ContrastIssue,
  LayoutReport,
  LayoutScanOptions,
  OverflowIssue,
  PageLike,
  PageScreenshotOptions,
  PlaywrightAuditOptions,
  ReactSourceInfo,
  StackingContextInfo,
  StackingDiagnosis,
  StackingIssue,
  StickyFailureReason,
  StickyIssue,
  TouchTargetIssue,
} from './types';
