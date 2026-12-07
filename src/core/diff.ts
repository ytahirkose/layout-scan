import type {
  LayoutReport,
  OverflowIssue,
  StackingIssue,
  StickyIssue,
} from '../types';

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
  baselineViewport: LayoutReport['viewport'];
  currentViewport: LayoutReport['viewport'];
  overflow: DiffCategoryResult<OverflowIssue>;
  sticky: DiffCategoryResult<StickyIssue>;
  stacking: DiffCategoryResult<StackingIssue>;
  baselineClsTotal: number;
  currentClsTotal: number;
  clsDelta: number;
  clsRegressed: boolean;
  addedCount: number;
  resolvedCount: number;
  unchangedCount: number;
  hasRegressions: boolean;
}

function overflowFingerprint(issue: OverflowIssue): string {
  return `overflow|${issue.selector}|${issue.direction}`;
}

function stickyFingerprint(issue: StickyIssue): string {
  return `sticky|${issue.selector}|${issue.reason}|${issue.blockingSelector ?? ''}`;
}

function stackingFingerprint(issue: StackingIssue): string {
  return `stacking|${issue.selector}|${issue.trappedBySelector}|${issue.trappedByProperty}`;
}

function diffIssueCategory<T>(
  baselineIssues: readonly T[],
  currentIssues: readonly T[],
  fingerprintOf: (issue: T) => string,
): DiffCategoryResult<T> {
  const baselineCounts = new Map<string, number>();
  for (const issue of baselineIssues) {
    const key = fingerprintOf(issue);
    baselineCounts.set(key, (baselineCounts.get(key) ?? 0) + 1);
  }

  const remainingFromBaseline = new Map(baselineCounts);
  const added: T[] = [];
  const unchanged: T[] = [];

  for (const issue of currentIssues) {
    const key = fingerprintOf(issue);
    const count = remainingFromBaseline.get(key) ?? 0;
    if (count > 0) {
      remainingFromBaseline.set(key, count - 1);
      unchanged.push(issue);
    } else {
      added.push(issue);
    }
  }

  const currentCounts = new Map<string, number>();
  for (const issue of currentIssues) {
    const key = fingerprintOf(issue);
    currentCounts.set(key, (currentCounts.get(key) ?? 0) + 1);
  }

  const remainingToMatchCurrent = new Map(currentCounts);
  const resolved: T[] = [];
  for (const issue of baselineIssues) {
    const key = fingerprintOf(issue);
    const count = remainingToMatchCurrent.get(key) ?? 0;
    if (count > 0) {
      remainingToMatchCurrent.set(key, count - 1);
    } else {
      resolved.push(issue);
    }
  }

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
    typeof options.clsRegressionThreshold === 'number' &&
    Number.isFinite(options.clsRegressionThreshold) &&
    options.clsRegressionThreshold >= 0
      ? options.clsRegressionThreshold
      : 0.05;

  const overflow = diffIssueCategory(
    baseline.overflow,
    current.overflow,
    overflowFingerprint,
  );
  const sticky = diffIssueCategory(
    baseline.sticky,
    current.sticky,
    stickyFingerprint,
  );
  const stacking = diffIssueCategory(
    baseline.stacking,
    current.stacking,
    stackingFingerprint,
  );

  const clsDelta = Number((current.clsTotal - baseline.clsTotal).toFixed(4));
  const clsRegressed = threshold === 0 ? clsDelta > 0 : clsDelta >= threshold;

  const addedCount =
    overflow.added.length + sticky.added.length + stacking.added.length;
  const resolvedCount =
    overflow.resolved.length + sticky.resolved.length + stacking.resolved.length;
  const unchangedCount =
    overflow.unchanged.length +
    sticky.unchanged.length +
    stacking.unchanged.length;

  return {
    baselineUrl: baseline.url,
    currentUrl: current.url,
    baselineViewport: baseline.viewport,
    currentViewport: current.viewport,
    overflow,
    sticky,
    stacking,
    baselineClsTotal: baseline.clsTotal,
    currentClsTotal: current.clsTotal,
    clsDelta,
    clsRegressed,
    addedCount,
    resolvedCount,
    unchangedCount,
    hasRegressions: addedCount > 0 || clsRegressed,
  };
}

/**
 * Formats a `LayoutReportDiff` into a concise, actionable summary for AI coding agents and CI logs.
 */
export function formatDiffForAgent(diff: LayoutReportDiff): string {
  const clsSign = diff.clsDelta > 0 ? '+' : '';
  const clsFlag = diff.clsRegressed ? ' [CLS REGRESSION]' : '';
  const header = `[layout-scan diff] ${diff.currentUrl} (${diff.currentViewport.width}x${diff.currentViewport.height}) — +${diff.addedCount} new, -${diff.resolvedCount} resolved, ${diff.unchangedCount} persisting | CLS ${diff.baselineClsTotal.toFixed(3)} -> ${diff.currentClsTotal.toFixed(3)} (${clsSign}${diff.clsDelta.toFixed(3)})${clsFlag}`;

  if (!diff.hasRegressions && diff.resolvedCount === 0) {
    return `${header}\nNo layout regressions or changes detected.`;
  }

  const lines: string[] = [header];

  if (diff.hasRegressions) {
    lines.push('', '## NEW REGRESSIONS');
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
        `- [sticky] ${item.selector} (${item.reason}${item.blockingSelector ? `, blocker: ${item.blockingSelector}` : ''})`,
        `  fix: ${item.suggestedFix}`,
      );
    }
    for (const item of diff.stacking.added) {
      lines.push(
        `- [stacking] ${item.selector} (z-index: ${item.zIndex}) trapped by ${item.trappedBySelector} (${item.trappedByProperty}: ${item.trappedByValue})`,
        `  fix: ${item.suggestedFix}`,
      );
    }
  } else {
    lines.push(`No regressions detected (${diff.resolvedCount} issue(s) resolved).`);
  }

  if (diff.resolvedCount > 0) {
    lines.push('', '## RESOLVED');
    for (const item of diff.overflow.resolved) {
      lines.push(`- [overflow] ${item.selector} (${item.direction})`);
    }
    for (const item of diff.sticky.resolved) {
      lines.push(`- [sticky] ${item.selector} (${item.reason})`);
    }
    for (const item of diff.stacking.resolved) {
      lines.push(`- [stacking] ${item.selector} (was trapped by ${item.trappedBySelector})`);
    }
  }

  return lines.join('\n');
}
