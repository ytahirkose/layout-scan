import type { LayoutReport, ReactSourceInfo } from "../types";
import {
  type BaselineKnownFindings,
  collectBaselineKnownFindings,
  isKnownBaselineFinding,
} from "./baseline";
import type { LayoutReportSetDiff } from "./diff";
import { normalizeSourceArtifact } from "./source-artifact";
import { safeReactSource, stripControlChars } from "./text-safety";
import { isClsOverThreshold, type LayoutVerdictOptions } from "./verdict";

/**
 * Options for `formatGitHubAnnotations`.
 */
export interface GitHubAnnotationsOptions {
  /** Maximum allowed CLS session score; CLS entries become `error` only above it. Defaults to `0.1`. */
  maxCls?: number;
  /**
   * Same semantics as `isLayoutReportFailing`: findings in failing categories are emitted as
   * `::error`, the rest (opt-in a11y categories, latent stacking traps, sub-threshold CLS) as
   * `::warning` / `::notice`.
   */
  failOn?: LayoutVerdictOptions["failOn"];
  /**
   * Repository root used to turn absolute React debug file paths into repo-relative `file=`
   * properties (so annotations attach to the changed file in the PR diff). Defaults to none.
   */
  srcRoot?: string;
  /**
   * Maximum number of annotation lines to emit (GitHub displays at most 10 errors + 10 warnings
   * per step and 50 per job). Defaults to `50`.
   */
  maxAnnotations?: number;
  /**
   * Baseline diff (e.g. `compareWithBaseline(...).setDiff`). Findings that already existed in the
   * baseline are emitted as `::notice` with a `(baseline)` title suffix, so only NEW findings
   * show up as errors/warnings. Since `1.6.0`.
   */
  baseline?: LayoutReportSetDiff;
}

type AnnotationLevel = "error" | "warning" | "notice";

interface Annotation {
  level: AnnotationLevel;
  title: string;
  message: string;
  reactSource?: ReactSourceInfo;
}

/** Escapes the message part of a GitHub workflow command. */
function escapeData(value: string): string {
  return stripControlChars(value).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

/** Escapes a `key=value` property of a GitHub workflow command. */
function escapeProperty(value: string): string {
  return escapeData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

function fileProperties(rawSource: ReactSourceInfo | undefined, srcRoot?: string): string {
  const source = safeReactSource(rawSource);
  if (!source?.fileName) return "";
  const artifact = normalizeSourceArtifact(source.fileName, srcRoot);
  // Only repository-relative paths can be mapped onto the PR diff.
  if (artifact.uriBaseId !== "%SRCROOT%") return "";
  let file: string;
  try {
    file = decodeURIComponent(artifact.uri);
  } catch {
    file = artifact.uri;
  }
  const parts = [`file=${escapeProperty(file)}`];
  if (typeof source.lineNumber === "number" && source.lineNumber > 0) {
    parts.push(`line=${source.lineNumber}`);
  }
  if (typeof source.columnNumber === "number" && source.columnNumber > 0) {
    parts.push(`col=${source.columnNumber}`);
  }
  return parts.join(",");
}

function collect(
  report: LayoutReport,
  options: GitHubAnnotationsOptions,
  knownFindings?: BaselineKnownFindings,
): Annotation[] {
  const failOn = options.failOn ?? {};
  const maxCls = options.maxCls ?? 0.1;
  const vp = `${report.viewport.width}x${report.viewport.height}`;
  const out: Annotation[] = [];
  const fails = (enabled: boolean): AnnotationLevel => (enabled ? "error" : "warning");

  for (const item of report.overflow) {
    out.push({
      level: fails(failOn.overflow !== false),
      title: `layout-scan overflow (${vp})`,
      message: `${item.message} Fix: ${item.suggestedFix}`,
      reactSource: item.reactSource,
    });
  }
  for (const item of report.sticky) {
    out.push({
      level: fails(failOn.sticky !== false),
      title: `layout-scan sticky (${vp})`,
      message: `${item.message} Fix: ${item.suggestedFix}`,
      reactSource: item.reactSource,
    });
  }
  for (const item of report.stacking) {
    const latent = item.severity === "low";
    out.push({
      level:
        failOn.stacking === false
          ? "warning"
          : latent && failOn.latentStacking !== true
            ? "notice"
            : "error",
      title: `layout-scan z-index trap (${vp})`,
      message: `${item.message} Fix: ${item.suggestedFix}`,
      reactSource: item.reactSource,
    });
  }
  const clsFails = failOn.cls !== false && isClsOverThreshold(report.clsTotal, maxCls);
  for (const item of report.cls) {
    out.push({
      level: clsFails ? "error" : "notice",
      title: `layout-scan CLS (${vp})`,
      message: `${item.message} Fix: ${item.suggestedFix}`,
      reactSource: item.sources[0]?.reactSource,
    });
  }
  for (const item of report.touchTargets ?? []) {
    out.push({
      level: failOn.touchTargets === true ? "error" : "warning",
      title: `layout-scan touch target (${vp})`,
      message: `${item.message} Fix: ${item.suggestedFix}`,
      reactSource: item.reactSource,
    });
  }
  for (const item of report.contrast ?? []) {
    out.push({
      level: failOn.contrast === true ? "error" : "warning",
      title: `layout-scan contrast (${vp})`,
      message: `${item.message} Fix: ${item.suggestedFix}`,
      reactSource: item.reactSource,
    });
  }
  if (knownFindings) {
    const issueOrder: Array<{ issue: object; cls: boolean }> = [
      ...report.overflow.map((issue) => ({ issue, cls: false })),
      ...report.sticky.map((issue) => ({ issue, cls: false })),
      ...report.stacking.map((issue) => ({ issue, cls: false })),
      ...report.cls.map((issue) => ({ issue, cls: true })),
      ...(report.touchTargets ?? []).map((issue) => ({ issue, cls: false })),
      ...(report.contrast ?? []).map((issue) => ({ issue, cls: false })),
    ];
    issueOrder.forEach(({ issue, cls }, i) => {
      const annotation = out[i];
      if (annotation && isKnownBaselineFinding(knownFindings, issue, vp, cls)) {
        annotation.level = "notice";
        annotation.title = `${annotation.title} (baseline)`;
      }
    });
  }
  return out;
}

const LEVEL_ORDER: Record<AnnotationLevel, number> = { error: 0, warning: 1, notice: 2 };

/**
 * Formats one or more `LayoutReport`s as GitHub Actions workflow commands
 * (`::error title=...::message`), one per finding, so issues show up as inline annotations on
 * the workflow run and — when a React debug source is known — on the changed file in the PR.
 * Failing findings come first; output is capped at `maxAnnotations` (default `50`).
 *
 * @example
 * ```ts
 * console.log(formatGitHubAnnotations(report, { srcRoot: process.cwd() }));
 * ```
 */
export function formatGitHubAnnotations(
  reports: LayoutReport | LayoutReport[],
  options: GitHubAnnotationsOptions = {},
): string {
  const list = Array.isArray(reports) ? reports : [reports];
  const max =
    typeof options.maxAnnotations === "number" &&
    Number.isFinite(options.maxAnnotations) &&
    options.maxAnnotations >= 1
      ? Math.floor(options.maxAnnotations)
      : 50;

  const knownFindings = options.baseline
    ? collectBaselineKnownFindings(options.baseline)
    : undefined;
  const all = list.flatMap((report) => collect(report, options, knownFindings));
  // Stable sort: errors first, keeping detector order within a level.
  const sorted = all
    .map((a, i) => ({ a, i }))
    .sort((x, y) => LEVEL_ORDER[x.a.level] - LEVEL_ORDER[y.a.level] || x.i - y.i)
    .map(({ a }) => a);

  const lines = sorted.slice(0, max).map((a) => {
    const file = fileProperties(a.reactSource, options.srcRoot);
    const props = [file, `title=${escapeProperty(a.title)}`].filter(Boolean).join(",");
    return `::${a.level} ${props}::${escapeData(a.message)}`;
  });

  if (sorted.length > max) {
    lines.push(
      `::notice title=layout-scan::${escapeData(`${sorted.length - max} more finding(s) omitted; use --format sarif or json for the full report.`)}`,
    );
  }
  return lines.join("\n");
}
