import type {
  ContrastIssue,
  LayoutReport,
  OverflowIssue,
  StackingIssue,
  StickyIssue,
  TouchTargetIssue,
} from "../types";
import { toSingleLine } from "./text-safety";

/**
 * Diff bucket for a single issue category comparing `baseline` vs `current` reports.
 */
export interface DiffCategoryResult<T> {
  added: T[];
  resolved: T[];
  unchanged: T[];
}

/**
 * Options for `diffLayoutReports`.
 */
export interface DiffLayoutReportsOptions {
  /**
   * Minimum CLS increase (`current.clsTotal - baseline.clsTotal`) considered a regression.
   * Defaults to `0.05`. Pass `0` to treat any positive CLS increase as a regression.
   */
  clsRegressionThreshold?: number;
}

/**
 * Structured regression diff between a `baseline` and `current` `LayoutReport`.
 */
export interface LayoutReportDiff {
  baselineUrl: string;
  currentUrl: string;
  baselineViewport: LayoutReport["viewport"];
  currentViewport: LayoutReport["viewport"];
  overflow: DiffCategoryResult<OverflowIssue>;
  sticky: DiffCategoryResult<StickyIssue>;
  stacking: DiffCategoryResult<StackingIssue>;
  touchTargets: DiffCategoryResult<TouchTargetIssue>;
  contrast: DiffCategoryResult<ContrastIssue>;
  baselineClsTotal: number;
  currentClsTotal: number;
  clsDelta: number;
  clsRegressed: boolean;
  addedCount: number;
  resolvedCount: number;
  unchangedCount: number;
  hasRegressions: boolean;
  /**
   * `true` when baseline and current were captured at different viewport sizes. Geometry-based
   * findings (overflow, sticky room) are not comparable across viewports, so treat the diff as
   * unreliable; use `diffLayoutReportsByViewport` to pair reports per viewport.
   */
  viewportMismatch: boolean;
}

/**
 * Per-viewport pairing produced by `diffLayoutReportsByViewport`.
 */
export interface LayoutReportSetDiff {
  /** Diffs for every viewport present in both sets, keyed `WIDTHxHEIGHT`. */
  diffs: Array<{ viewport: string; diff: LayoutReportDiff }>;
  /** Current reports whose viewport has no baseline (cannot be diffed). */
  unmatchedCurrent: LayoutReport[];
  /** Baseline reports whose viewport is missing from the current run. */
  unmatchedBaseline: LayoutReport[];
  hasRegressions: boolean;
}

/** Removes positional `:nth-of-type(N)` / `:nth-child(N)` segments that shift when siblings change. */
function stripPositional(selector: string | undefined): string {
  return (selector ?? "").replace(/:nth-(?:of-type|child)\(\d+\)/g, "");
}

function looseOverflowFingerprint(issue: OverflowIssue): string {
  return `overflow|${stripPositional(issue.selector)}|${issue.direction}`;
}

function looseStickyFingerprint(issue: StickyIssue): string {
  return `sticky|${stripPositional(issue.selector)}|${issue.reason}|${stripPositional(issue.blockingSelector)}`;
}

function looseStackingFingerprint(issue: StackingIssue): string {
  return `stacking|${stripPositional(issue.selector)}|${stripPositional(issue.trappedBySelector)}|${issue.trappedByProperty}`;
}

function touchTargetFingerprint(issue: TouchTargetIssue): string {
  return `touch-target|${issue.selector}|${issue.severity}`;
}

function looseTouchTargetFingerprint(issue: TouchTargetIssue): string {
  // Severity is intentionally omitted so a re-classification (e.g. a < 24px target that now
  // passes the WCAG 2.5.8 spacing exception and is downgraded to a warning) is not reported as
  // one "new" + one "resolved" finding against an older baseline.
  return `touch-target|${stripPositional(issue.selector)}`;
}

function contrastFingerprint(issue: ContrastIssue): string {
  return `contrast|${issue.selector}|${issue.foregroundColor}|${issue.backgroundColor}`;
}

function looseContrastFingerprint(issue: ContrastIssue): string {
  return `contrast|${stripPositional(issue.selector)}|${issue.foregroundColor}|${issue.backgroundColor}`;
}

function overflowFingerprint(issue: OverflowIssue): string {
  return `overflow|${issue.selector}|${issue.direction}`;
}

function stickyFingerprint(issue: StickyIssue): string {
  return `sticky|${issue.selector}|${issue.reason}|${issue.blockingSelector ?? ""}`;
}

function stackingFingerprint(issue: StackingIssue): string {
  return `stacking|${issue.selector}|${issue.trappedBySelector}|${issue.trappedByProperty}`;
}

/**
 * Matches issues in tiers: exact fingerprints first, then positional-insensitive fingerprints
 * (so inserting an unrelated sibling that renumbers `:nth-of-type(N)` does not turn a persisting
 * issue into a "new" + "resolved" pair).
 */
function diffIssueCategory<T>(
  baselineIssues: readonly T[],
  currentIssues: readonly T[],
  fingerprintTiers: ReadonlyArray<(issue: T) => string>,
): DiffCategoryResult<T> {
  const unmatchedBaseline = new Set<number>(baselineIssues.map((_, i) => i));
  const unmatchedCurrent = new Set<number>(currentIssues.map((_, i) => i));

  for (const fingerprintOf of fingerprintTiers) {
    const pool = new Map<string, number[]>();
    for (const i of unmatchedBaseline) {
      const key = fingerprintOf(baselineIssues[i] as T);
      const list = pool.get(key);
      if (list) list.push(i);
      else pool.set(key, [i]);
    }
    for (const i of [...unmatchedCurrent]) {
      const key = fingerprintOf(currentIssues[i] as T);
      const list = pool.get(key);
      const match = list?.shift();
      if (match !== undefined) {
        unmatchedBaseline.delete(match);
        unmatchedCurrent.delete(i);
      }
    }
  }

  const added: T[] = [];
  const unchanged: T[] = [];
  currentIssues.forEach((issue, i) => {
    if (unmatchedCurrent.has(i)) added.push(issue);
    else unchanged.push(issue);
  });
  const resolved = baselineIssues.filter((_, i) => unmatchedBaseline.has(i));

  return { added, resolved, unchanged };
}

/**
 * Compares a `baseline` `LayoutReport` against a `current` `LayoutReport` using
 * stable issue fingerprints across overflow, sticky, and stacking categories plus CLS delta.
 */
export function diffLayoutReports(
  baseline: LayoutReport,
  current: LayoutReport,
  options: DiffLayoutReportsOptions = {},
): LayoutReportDiff {
  const threshold =
    typeof options.clsRegressionThreshold === "number" &&
    Number.isFinite(options.clsRegressionThreshold) &&
    options.clsRegressionThreshold >= 0
      ? options.clsRegressionThreshold
      : 0.05;

  const overflow = diffIssueCategory(baseline.overflow, current.overflow, [
    overflowFingerprint,
    looseOverflowFingerprint,
  ]);
  const sticky = diffIssueCategory(baseline.sticky, current.sticky, [
    stickyFingerprint,
    looseStickyFingerprint,
  ]);
  const stacking = diffIssueCategory(baseline.stacking, current.stacking, [
    stackingFingerprint,
    looseStackingFingerprint,
  ]);
  const touchTargets = diffIssueCategory(baseline.touchTargets ?? [], current.touchTargets ?? [], [
    touchTargetFingerprint,
    looseTouchTargetFingerprint,
  ]);
  const contrast = diffIssueCategory(baseline.contrast ?? [], current.contrast ?? [], [
    contrastFingerprint,
    looseContrastFingerprint,
  ]);

  const clsDelta = Number((current.clsTotal - baseline.clsTotal).toFixed(4));
  const clsRegressed = threshold === 0 ? clsDelta > 0 : clsDelta >= threshold;

  const addedCount =
    overflow.added.length +
    sticky.added.length +
    stacking.added.length +
    touchTargets.added.length +
    contrast.added.length;
  const resolvedCount =
    overflow.resolved.length +
    sticky.resolved.length +
    stacking.resolved.length +
    touchTargets.resolved.length +
    contrast.resolved.length;
  const unchangedCount =
    overflow.unchanged.length +
    sticky.unchanged.length +
    stacking.unchanged.length +
    touchTargets.unchanged.length +
    contrast.unchanged.length;

  return {
    baselineUrl: baseline.url,
    currentUrl: current.url,
    baselineViewport: baseline.viewport,
    currentViewport: current.viewport,
    overflow,
    sticky,
    stacking,
    touchTargets,
    contrast,
    baselineClsTotal: baseline.clsTotal,
    currentClsTotal: current.clsTotal,
    clsDelta,
    clsRegressed,
    addedCount,
    resolvedCount,
    unchangedCount,
    hasRegressions: addedCount > 0 || clsRegressed,
    viewportMismatch:
      baseline.viewport.width !== current.viewport.width ||
      baseline.viewport.height !== current.viewport.height,
  };
}

function viewportKey(report: LayoutReport): string {
  return `${report.viewport.width}x${report.viewport.height}`;
}

/**
 * Diffs two multi-viewport report sets (e.g. `AuditUrlResult.reports` from CI runs), pairing
 * reports by viewport size so mobile is never compared against desktop.
 */
export function diffLayoutReportsByViewport(
  baselines: readonly LayoutReport[],
  currents: readonly LayoutReport[],
  options: DiffLayoutReportsOptions = {},
): LayoutReportSetDiff {
  const baselineByViewport = new Map<string, LayoutReport>();
  for (const report of baselines) {
    if (!baselineByViewport.has(viewportKey(report))) {
      baselineByViewport.set(viewportKey(report), report);
    }
  }

  const diffs: LayoutReportSetDiff["diffs"] = [];
  const unmatchedCurrent: LayoutReport[] = [];
  const matchedKeys = new Set<string>();
  for (const report of currents) {
    const key = viewportKey(report);
    const baseline = baselineByViewport.get(key);
    if (!baseline || matchedKeys.has(key)) {
      unmatchedCurrent.push(report);
      continue;
    }
    matchedKeys.add(key);
    diffs.push({ viewport: key, diff: diffLayoutReports(baseline, report, options) });
  }
  const unmatchedBaseline = baselines.filter((r) => !matchedKeys.has(viewportKey(r)));

  return {
    diffs,
    unmatchedCurrent,
    unmatchedBaseline,
    hasRegressions: diffs.some((d) => d.diff.hasRegressions),
  };
}

function viewportWarning(diff: LayoutReportDiff): string {
  return `WARNING: viewport mismatch (baseline ${diff.baselineViewport.width}x${diff.baselineViewport.height} vs current ${diff.currentViewport.width}x${diff.currentViewport.height}); geometry findings are not comparable. Use diffLayoutReportsByViewport().`;
}

/**
 * Formats a `LayoutReportDiff` into a concise, actionable summary for AI coding agents and CI logs.
 */
export function formatDiffForAgent(diff: LayoutReportDiff): string {
  const clsSign = diff.clsDelta > 0 ? "+" : "";
  const clsFlag = diff.clsRegressed ? " [CLS REGRESSION]" : "";
  const header = toSingleLine(
    `[layout-scan diff] ${diff.currentUrl} (${diff.currentViewport.width}x${diff.currentViewport.height}) — +${diff.addedCount} new, -${diff.resolvedCount} resolved, ${diff.unchangedCount} persisting | CLS ${diff.baselineClsTotal.toFixed(3)} -> ${diff.currentClsTotal.toFixed(3)} (${clsSign}${diff.clsDelta.toFixed(3)})${clsFlag}`,
  );

  if (!diff.hasRegressions && diff.resolvedCount === 0) {
    return diff.viewportMismatch
      ? `${header}\n${viewportWarning(diff)}\nNo layout regressions or changes detected.`
      : `${header}\nNo layout regressions or changes detected.`;
  }

  const lines: string[] = [header];
  if (diff.viewportMismatch) {
    lines.push(viewportWarning(diff));
  }

  if (diff.hasRegressions) {
    lines.push("", "## NEW REGRESSIONS");
    if (diff.clsRegressed) {
      lines.push(
        `- CLS regression: ${diff.baselineClsTotal.toFixed(4)} -> ${diff.currentClsTotal.toFixed(4)} (${clsSign}${diff.clsDelta.toFixed(4)})`,
      );
    }
    for (const item of diff.overflow.added) {
      lines.push(
        `- [overflow] ${item.selector} (+${item.overflowPx}px ${item.direction})`,
        `  fix: ${item.suggestedFix}`,
      );
    }
    for (const item of diff.sticky.added) {
      lines.push(
        `- [sticky] ${item.selector} (${item.reason}${item.blockingSelector ? `, blocker: ${item.blockingSelector}` : ""})`,
        `  fix: ${item.suggestedFix}`,
      );
    }
    for (const item of diff.stacking.added) {
      lines.push(
        `- [stacking] ${item.selector} (z-index: ${item.zIndex}) trapped by ${item.trappedBySelector} (${item.trappedByProperty}: ${item.trappedByValue})`,
        `  fix: ${item.suggestedFix}`,
      );
    }
    for (const item of diff.touchTargets.added) {
      lines.push(
        `- [touch-target] ${item.selector} (${item.width}x${item.height}px < ${item.minRequired}px)`,
        `  fix: ${item.suggestedFix}`,
      );
    }
    for (const item of diff.contrast.added) {
      lines.push(
        `- [contrast] ${item.selector} (${item.contrastRatio.toFixed(2)}:1 < ${item.requiredRatio}:1, ${item.foregroundColor} on ${item.backgroundColor})`,
        `  fix: ${item.suggestedFix}`,
      );
    }
  } else {
    lines.push(`No regressions detected (${diff.resolvedCount} issue(s) resolved).`);
  }

  if (diff.resolvedCount > 0) {
    lines.push("", "## RESOLVED");
    for (const item of diff.overflow.resolved) {
      lines.push(`- [overflow] ${item.selector} (${item.direction})`);
    }
    for (const item of diff.sticky.resolved) {
      lines.push(`- [sticky] ${item.selector} (${item.reason})`);
    }
    for (const item of diff.stacking.resolved) {
      lines.push(`- [stacking] ${item.selector} (was trapped by ${item.trappedBySelector})`);
    }
    for (const item of diff.touchTargets.resolved) {
      lines.push(`- [touch-target] ${item.selector} (${item.width}x${item.height}px)`);
    }
    for (const item of diff.contrast.resolved) {
      lines.push(
        `- [contrast] ${item.selector} (${item.foregroundColor} on ${item.backgroundColor})`,
      );
    }
  }

  // Baseline files can be edited by hand: their strings are no more trusted than a page's.
  return lines.map((line) => toSingleLine(line)).join("\n");
}
