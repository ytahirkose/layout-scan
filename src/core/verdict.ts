import type { LayoutReport, StackingIssue } from '../types';

/**
 * Options controlling which `LayoutReport` findings count as blocking failures.
 */
export interface LayoutVerdictOptions {
  /** Maximum allowed CLS session score. `0` means any shift fails. Defaults to `0.1`. */
  maxCls?: number;
  /**
   * Categories that count toward failure.
   * `overflow`, `sticky`, `stacking`, `cls` default to `true`.
   * `latentStacking`, `touchTargets`, and `contrast` default to `false` (opt-in).
   */
  failOn?: {
    overflow?: boolean;
    sticky?: boolean;
    stacking?: boolean;
    cls?: boolean;
    /**
     * Also fail on `severity: 'low'` stacking traps (a trapped `z-index` with no overlapping
     * competitor currently painting above its stacking context). Defaults to `false`.
     */
    latentStacking?: boolean;
    /** Also fail on touch target size issues (WCAG 2.2 SC 2.5.8). Defaults to `false`. */
    touchTargets?: boolean;
    /** Also fail on WCAG low-contrast text issues (SC 1.4.3). Defaults to `false`. */
    contrast?: boolean;
  };
}

/**
 * Returns `true` when the CLS total violates `maxCls` (`0` = any positive shift fails).
 */
export function isClsOverThreshold(clsTotal: number, maxCls = 0.1): boolean {
  return maxCls === 0 ? clsTotal > 0 : clsTotal > maxCls;
}

function isBlockingStackingIssue(issue: StackingIssue, includeLatent: boolean): boolean {
  return includeLatent || issue.severity !== 'low';
}

/**
 * Counts findings that make a report fail under the given thresholds:
 * overflow + sticky + non-latent stacking traps + CLS entries (only when `clsTotal` exceeds `maxCls`),
 * plus touchTargets / contrast only when opted in via `failOn`.
 */
export function countBlockingIssues(
  report: LayoutReport,
  options: LayoutVerdictOptions = {},
): number {
  const failOn = options.failOn ?? {};
  const maxCls = options.maxCls ?? 0.1;
  const includeLatent = failOn.latentStacking === true;
  let count = 0;
  if (failOn.overflow !== false) count += report.overflow.length;
  if (failOn.sticky !== false) count += report.sticky.length;
  if (failOn.stacking !== false) {
    count += report.stacking.filter((issue) =>
      isBlockingStackingIssue(issue, includeLatent),
    ).length;
  }
  if (failOn.cls !== false && isClsOverThreshold(report.clsTotal, maxCls)) {
    count += report.cls.length;
  }
  if (failOn.touchTargets === true) {
    count += report.touchTargets?.length ?? 0;
  }
  if (failOn.contrast === true) {
    count += report.contrast?.length ?? 0;
  }
  return count;
}

/**
 * Returns `true` when a `LayoutReport` should fail a CI gate under the given thresholds.
 * Latent (`severity: 'low'`) stacking traps, `touchTargets`, and `contrast` do not fail
 * unless explicitly enabled in `failOn`.
 */
export function isLayoutReportFailing(
  report: LayoutReport,
  options: LayoutVerdictOptions = {},
): boolean {
  const failOn = options.failOn ?? {};
  const maxCls = options.maxCls ?? 0.1;
  const includeLatent = failOn.latentStacking === true;
  return (
    (failOn.overflow !== false && report.overflow.length > 0) ||
    (failOn.sticky !== false && report.sticky.length > 0) ||
    (failOn.stacking !== false &&
      report.stacking.some((issue) => isBlockingStackingIssue(issue, includeLatent))) ||
    (failOn.cls !== false && isClsOverThreshold(report.clsTotal, maxCls)) ||
    (failOn.touchTargets === true && (report.touchTargets?.length ?? 0) > 0) ||
    (failOn.contrast === true && (report.contrast?.length ?? 0) > 0)
  );
}
