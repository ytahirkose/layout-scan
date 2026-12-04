import { formatForAgent } from './core/agent-format';
import {
  extractReactSource,
  getSelectorPath,
  isBrowser,
  isIgnoredElement,
  isVisibleElement,
} from './core/dom';
import { observeLayoutShifts } from './detectors/cls';
import { findOverflowElements } from './detectors/overflow';
import {
  diagnoseStackingContext,
  findTrappedZIndexElements,
  getStackingContextReason,
} from './detectors/stacking';
import { findBrokenSticky } from './detectors/sticky';
import { mountHud } from './overlay/hud';
import type { ClsIssue, LayoutReport, LayoutScanOptions } from './types';

let activeCleanup: (() => void) | null = null;

function createEmptyReport(): LayoutReport {
  return {
    url: 'ssr',
    timestamp: Date.now(),
    viewport: { width: 0, height: 0 },
    clsTotal: 0,
    cls: [],
    overflow: [],
    sticky: [],
    stacking: [],
    totalIssues: 0,
  };
}

function buildReport(
  options: LayoutScanOptions,
  clsHistory: ClsIssue[],
): LayoutReport {
  if (!isBrowser()) {
    return createEmptyReport();
  }

  const root = options.root ?? document;
  const overflowTolerance = options.overflowTolerance ?? 1;
  const minZIndexThreshold = options.minZIndexThreshold ?? 10;
  const maxDepth = options.maxDepth ?? 50;

  const overflow = findOverflowElements(root, overflowTolerance, maxDepth);
  const sticky = findBrokenSticky(root, maxDepth);
  const stacking = findTrappedZIndexElements(root, maxDepth, minZIndexThreshold);

  const clsTotal = Number(
    clsHistory.reduce((sum, entry) => sum + entry.value, 0).toFixed(4),
  );

  const width = document.documentElement?.clientWidth || window.innerWidth || 0;
  const height = document.documentElement?.clientHeight || window.innerHeight || 0;

  return {
    url: window.location?.href ?? 'about:blank',
    timestamp: Date.now(),
    viewport: { width, height },
    clsTotal,
    cls: [...clsHistory],
    overflow,
    sticky,
    stacking,
    totalIssues:
      overflow.length + sticky.length + stacking.length + clsHistory.length,
  };
}

/**
 * Performs a synchronous single-pass layout audit in the browser (SSR-safe).
 */
export function scanLayout(options: LayoutScanOptions = {}): LayoutReport {
  const report = buildReport(options, []);
  options.onReport?.(report);
  return report;
}

/**
 * Starts continuous layout scanning in the browser: mounts the isolated Shadow DOM HUD,
 * observes CLS shifts via `PerformanceObserver`, rescans on resize, and returns a cleanup function.
 */
export function startLayoutScan(options: LayoutScanOptions = {}): () => void {
  if (!isBrowser()) {
    return () => {};
  }

  stopLayoutScan();

  const clsHistory: ClsIssue[] = [];
  let report = buildReport(options, clsHistory);
  options.onReport?.(report);

  let hud = options.overlay === false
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
    report = buildReport(options, clsHistory);
    hud?.update(report);
    options.onReport?.(report);
  };

  const stopCls = options.trackCls === false
    ? () => {}
    : observeLayoutShifts((shift) => {
        clsHistory.push(shift);
        report = buildReport(options, clsHistory);
        hud?.update(report);
        options.onClsShift?.(shift, report);
      });

  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  const onResize = () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(refresh, 120);
  };

  window.addEventListener('resize', onResize);

  const cleanup = () => {
    window.removeEventListener('resize', onResize);
    if (resizeTimer) clearTimeout(resizeTimer);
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
  diagnoseStackingContext,
  extractReactSource,
  findBrokenSticky,
  findOverflowElements,
  findTrappedZIndexElements,
  formatForAgent,
  getSelectorPath,
  getStackingContextReason,
  isBrowser,
  isIgnoredElement,
  isVisibleElement,
  observeLayoutShifts,
};

export type {
  ClsIssue,
  ClsRectSnapshot,
  ClsSourceInfo,
  LayoutReport,
  LayoutScanOptions,
  OverflowIssue,
  PageLike,
  PlaywrightAuditOptions,
  ReactSourceInfo,
  StackingContextInfo,
  StackingDiagnosis,
  StackingIssue,
  StickyFailureReason,
  StickyIssue,
} from './types';
