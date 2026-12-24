import { type FormatForAgentOptions, formatForAgent } from "./core/agent-format";
import {
  type AgentSnapshot,
  type AgentSnapshotCategory,
  type AgentSnapshotIssueItem,
  type AgentSnapshotOptions,
  formatAgentSnapshot,
} from "./core/agent-snapshot";
import {
  type BaselineCompareOptions,
  type BaselineVerdict,
  compareWithBaseline,
  parseBaselineReports,
} from "./core/baseline";
import {
  type DiffCategoryResult,
  type DiffLayoutReportsOptions,
  diffLayoutReports,
  diffLayoutReportsByViewport,
  formatDiffForAgent,
  type LayoutReportDiff,
  type LayoutReportSetDiff,
} from "./core/diff";
import { computeClsScore } from "./core/engine/cls";
import { findLowContrastElements } from "./core/engine/contrast";
import { isBrowser } from "./core/engine/dom";
import { isIgnoredElement } from "./core/engine/ignore";
import { type ObserveLayoutShiftsOptions, observeLayoutShifts } from "./core/engine/observe-cls";
import { findOverflowElements } from "./core/engine/overflow";
import { extractReactSource } from "./core/engine/react-source";
import { scanLayoutSync } from "./core/engine/scan";
import { getSelectorPath } from "./core/engine/selectors";
import { findTrappedZIndexElements } from "./core/engine/stacking";
import { diagnoseStackingContext, getStackingContextReason } from "./core/engine/stacking-context";
import { findBrokenSticky } from "./core/engine/sticky";
import { findSmallTouchTargets } from "./core/engine/touch-target";
import { isVisibleElement } from "./core/engine/visibility";
import { formatGitHubAnnotations, type GitHubAnnotationsOptions } from "./core/github-annotations";
import { formatGitHubPrComment, type GitHubPrCommentOptions } from "./core/pr-comment";
import { formatSarif } from "./core/sarif";
import type {
  FormatSarifOptions,
  SarifLevel,
  SarifLocation,
  SarifLog,
  SarifMessage,
  SarifResult,
  SarifRule,
  SarifRuleId,
  SarifRun,
} from "./core/sarif-types";
import {
  countBlockingIssues,
  isLayoutReportFailing,
  type LayoutVerdictOptions,
} from "./core/verdict";
import { mountHud } from "./overlay/hud";
import type { ClsIssue, LayoutReport, LayoutScanOptions } from "./types";

let activeCleanup: (() => void) | null = null;

/** Most recent live CLS shifts kept by `startLayoutScan` (older ones only count toward `clsTotal`). */
const MAX_LIVE_CLS_ENTRIES = 200;

function buildReport(
  options: LayoutScanOptions,
  clsHistory: ClsIssue[],
  clsTotalOverride?: number,
): LayoutReport {
  return scanLayoutSync(options, clsHistory, true, clsTotalOverride);
}

/**
 * Incremental Core Web Vitals session-window CLS (1s gap / 5s window) so live sessions can drop
 * old shift objects without changing the reported maximum.
 */
function createClsAccumulator(): {
  add: (value: number, startTime: number) => void;
  max: () => number;
} {
  let maxSession = 0;
  let sessionValue = 0;
  let sessionFirst = 0;
  let sessionLast = 0;
  return {
    add(value, startTime) {
      if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(startTime)) return;
      if (
        sessionValue > 0 &&
        startTime >= sessionLast &&
        startTime - sessionLast < 1000 &&
        startTime - sessionFirst < 5000
      ) {
        sessionValue += value;
        sessionLast = startTime;
      } else {
        sessionValue = value;
        sessionFirst = startTime;
        sessionLast = startTime;
      }
      if (sessionValue > maxSession) maxSession = sessionValue;
    },
    max: () => Number(maxSession.toFixed(4)),
  };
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
  const clsAccumulator = createClsAccumulator();
  const pendingClsShifts: ClsIssue[] = [];
  let clsRafId: number | null = null;
  let clsFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  let report = buildReport(options, clsHistory, clsAccumulator.max());
  options.onReport?.(report);

  let hud =
    options.overlay === false
      ? null
      : mountHud(report, {
          onRescan: () => {
            report = buildReport(options, clsHistory, clsAccumulator.max());
            options.onReport?.(report);
            return report;
          },
          onClose: () => {
            stopLayoutScan();
          },
        });

  const refresh = () => {
    if (disposed) return;
    report = buildReport(options, clsHistory, clsAccumulator.max());
    hud?.update(report);
    options.onReport?.(report);
  };

  const flushClsBatch = () => {
    clsRafId = null;
    clsFallbackTimer = null;
    if (disposed || pendingClsShifts.length === 0) return;
    const batch = pendingClsShifts.splice(0, pendingClsShifts.length);
    report = buildReport(options, clsHistory, clsAccumulator.max());
    hud?.update(report);
    options.onReport?.(report);
    for (const shift of batch) {
      if (disposed) break;
      options.onClsShift?.(shift, report);
    }
  };

  const scheduleClsRefresh = () => {
    if (clsRafId !== null || clsFallbackTimer !== null) return;
    if (typeof requestAnimationFrame === "function") {
      clsRafId = requestAnimationFrame(flushClsBatch);
    } else {
      clsFallbackTimer = setTimeout(flushClsBatch, 16);
    }
  };

  const stopCls =
    options.trackCls === false
      ? () => {}
      : observeLayoutShifts(
          (shift) => {
            clsAccumulator.add(shift.value, shift.startTime);
            clsHistory.push(shift);
            if (clsHistory.length > MAX_LIVE_CLS_ENTRIES) {
              clsHistory.splice(0, clsHistory.length - MAX_LIVE_CLS_ENTRIES);
            }
            pendingClsShifts.push(shift);
            scheduleClsRefresh();
          },
          options.ignoreSelectors ? { ignoreSelectors: options.ignoreSelectors } : {},
        );

  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  const onResize = () => {
    if (resizeTimer) {
      clearTimeout(resizeTimer);
      resizeTimer = null;
    }
    resizeTimer = setTimeout(refresh, 120);
  };

  window.addEventListener("resize", onResize);

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener("resize", onResize);
    if (resizeTimer) {
      clearTimeout(resizeTimer);
      resizeTimer = null;
    }
    if (clsRafId !== null && typeof cancelAnimationFrame === "function") {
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
} from "./types";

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
  ObserveLayoutShiftsOptions,
  SarifLevel,
  SarifLocation,
  SarifLog,
  SarifMessage,
  SarifResult,
  SarifRule,
  SarifRuleId,
  SarifRun,
};
export {
  compareWithBaseline,
  computeClsScore,
  countBlockingIssues,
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
  isLayoutReportFailing,
  isVisibleElement,
  observeLayoutShifts,
  parseBaselineReports,
};
