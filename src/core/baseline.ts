import type { LayoutReport } from "../types";
import {
  type DiffLayoutReportsOptions,
  diffLayoutReportsByViewport,
  type LayoutReportSetDiff,
} from "./diff";
import { countBlockingIssues, type LayoutVerdictOptions } from "./verdict";

/**
 * Options for `compareWithBaseline`: the CI verdict thresholds plus diff tuning.
 */
export interface BaselineCompareOptions extends LayoutVerdictOptions, DiffLayoutReportsOptions {}

/**
 * Result of `compareWithBaseline`.
 */
export interface BaselineVerdict {
  /** `true` when no NEW blocking finding (per `failOn` / `maxCls`) appeared versus the baseline. */
  passed: boolean;
  /** Number of new findings that would fail the gate (known baseline issues are not counted). */
  newBlockingIssues: number;
  /** Full per-viewport diff (added / resolved / unchanged per category). */
  setDiff: LayoutReportSetDiff;
  /** New blocking findings per current viewport (`WIDTHxHEIGHT`), in report order. Since `1.6.0`. */
  perViewport: Array<{ viewport: string; newBlockingIssues: number; matchedBaseline: boolean }>;
}

/**
 * Which current findings already existed in the baseline (by object identity, as returned by
 * `diffLayoutReportsByViewport`) plus the viewports whose CLS did not regress. Used by the
 * baseline-aware output formatters (`formatGitHubAnnotations`, `formatSarif`,
 * `formatGitHubPrComment`). @internal
 */
export interface BaselineKnownFindings {
  known: Set<object>;
  clsKnownViewports: Set<string>;
  matchedViewports: Set<string>;
}

/** @internal */
export function collectBaselineKnownFindings(setDiff: LayoutReportSetDiff): BaselineKnownFindings {
  const known = new Set<object>();
  const clsKnownViewports = new Set<string>();
  const matchedViewports = new Set<string>();
  for (const { viewport, diff } of setDiff.diffs) {
    matchedViewports.add(viewport);
    for (const list of [
      diff.overflow.unchanged,
      diff.sticky.unchanged,
      diff.stacking.unchanged,
      diff.touchTargets.unchanged,
      diff.contrast.unchanged,
    ] as object[][]) {
      for (const issue of list) known.add(issue);
    }
    if (!diff.clsRegressed) clsKnownViewports.add(viewport);
  }
  return { known, clsKnownViewports, matchedViewports };
}

/** @internal True when `issue` (from a report at `viewport`) already existed in the baseline. */
export function isKnownBaselineFinding(
  findings: BaselineKnownFindings,
  issue: object,
  viewport: string,
  isCls: boolean,
): boolean {
  if (isCls) return findings.clsKnownViewports.has(viewport);
  return findings.known.has(issue);
}

function isReportLike(value: unknown): value is LayoutReport {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<LayoutReport>;
  return (
    typeof r.viewport === "object" &&
    r.viewport !== null &&
    typeof r.viewport.width === "number" &&
    typeof r.viewport.height === "number" &&
    Array.isArray(r.overflow) &&
    Array.isArray(r.sticky) &&
    Array.isArray(r.stacking) &&
    Array.isArray(r.cls) &&
    typeof r.clsTotal === "number" &&
    [r.overflow, r.sticky, r.stacking, r.cls, r.touchTargets ?? [], r.contrast ?? []].every(
      (list) =>
        Array.isArray(list) && list.every((item) => typeof item === "object" && item !== null),
    )
  );
}

/**
 * Extracts `LayoutReport[]` from any JSON shape layout-scan writes: a single report
 * (`check --mobile --format json`), an `AuditUrlResult` (`{ reports: [...] }`, the multi-viewport
 * `--format json` output), or a plain array of reports. Throws a descriptive error otherwise.
 */
export function parseBaselineReports(json: unknown): LayoutReport[] {
  const candidates: unknown[] = Array.isArray(json)
    ? json
    : json && typeof json === "object" && Array.isArray((json as { reports?: unknown }).reports)
      ? (json as { reports: unknown[] }).reports
      : [json];
  if (candidates.length === 0 || !candidates.every(isReportLike)) {
    throw new Error(
      "[layout-scan] Baseline is not a layout-scan report. Create it with `layout-scan check <url> --format json --output <file>` (or --update-baseline).",
    );
  }
  return candidates as LayoutReport[];
}

/**
 * Compares current reports with a saved baseline (paired by viewport size) and returns a CI
 * verdict that fails only on NEW blocking findings — so a legacy page can adopt layout-scan
 * without fixing every existing issue first. Persisting issues are tolerated; CLS fails only
 * when it both exceeds `maxCls` and regressed by `clsRegressionThreshold` (default `0.05`).
 * Viewports with no baseline counterpart are judged on all of their findings.
 *
 * @example
 * ```ts
 * const baseline = parseBaselineReports(JSON.parse(fs.readFileSync('layout-baseline.json', 'utf8')));
 * const { passed, setDiff } = compareWithBaseline(baseline, [report]);
 * if (!passed) throw new Error(setDiff.diffs.map((d) => formatDiffForAgent(d.diff)).join('\n'));
 * ```
 */
export function compareWithBaseline(
  baselines: readonly LayoutReport[],
  currents: readonly LayoutReport[],
  options: BaselineCompareOptions = {},
): BaselineVerdict {
  const setDiff = diffLayoutReportsByViewport(baselines, currents, options);
  const verdict: LayoutVerdictOptions = { maxCls: options.maxCls, failOn: options.failOn };
  let newBlockingIssues = 0;
  const perViewportCounts = new Map<LayoutReport, number>();

  for (const { diff } of setDiff.diffs) {
    const current = currents.find(
      (r) =>
        r.viewport.width === diff.currentViewport.width &&
        r.viewport.height === diff.currentViewport.height,
    );
    if (!current) continue;
    const onlyNew: LayoutReport = {
      ...current,
      overflow: diff.overflow.added,
      sticky: diff.sticky.added,
      stacking: diff.stacking.added,
      touchTargets: diff.touchTargets.added,
      contrast: diff.contrast.added,
      cls: diff.clsRegressed ? current.cls : [],
      clsTotal: diff.clsRegressed ? current.clsTotal : 0,
    };
    const count = countBlockingIssues(onlyNew, verdict);
    perViewportCounts.set(current, count);
    newBlockingIssues += count;
  }
  for (const report of setDiff.unmatchedCurrent) {
    const count = countBlockingIssues(report, verdict);
    perViewportCounts.set(report, count);
    newBlockingIssues += count;
  }

  const unmatched = new Set(setDiff.unmatchedCurrent);
  const perViewport = currents.map((report) => ({
    viewport: `${report.viewport.width}x${report.viewport.height}`,
    newBlockingIssues: perViewportCounts.get(report) ?? 0,
    matchedBaseline: !unmatched.has(report),
  }));

  return { passed: newBlockingIssues === 0, newBlockingIssues, setDiff, perViewport };
}
