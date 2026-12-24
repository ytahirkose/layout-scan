import type { LayoutReport, ReactSourceInfo } from "../types";
import { safeReactSource, toSingleLine } from "./text-safety";

export type AgentSnapshotCategory =
  "cls" | "overflow" | "sticky" | "stacking" | "touchTargets" | "contrast";

export interface AgentSnapshotOptions {
  /** Maximum number of top issues included per category. Defaults to `5`. */
  maxPerCategory?: number;
  /** Output format: ultra-compact `'text'` (default) or minified `'json'`. */
  format?: "text" | "json";
  /** Include raw element bounding rects (`rect` / `previousRect` / `currentRect`). Defaults to `false`. */
  includeRects?: boolean;
}

export interface AgentSnapshotIssueItem {
  selector: string;
  severity: "error" | "warning" | "note";
  summary: string;
  fix: string;
  react?: string;
  rect?: Record<string, number>;
}

export interface AgentSnapshot {
  url: string;
  viewport: string;
  cls: number;
  counts: {
    total: number;
    error: number;
    warning: number;
    note: number;
    overflow: number;
    sticky: number;
    stacking: number;
    cls: number;
    touchTargets: number;
    contrast: number;
  };
  topIssues: Partial<Record<AgentSnapshotCategory, AgentSnapshotIssueItem[]>>;
  truncated: Partial<Record<AgentSnapshotCategory, number>>;
}

const SEVERITY_RANK: Record<"error" | "warning" | "note", number> = {
  error: 0,
  warning: 1,
  note: 2,
};

function formatCompactReact(rawSource?: ReactSourceInfo): string | undefined {
  const source = safeReactSource(rawSource);
  if (!source) return undefined;
  const loc = source.fileName
    ? ` ${source.fileName}${typeof source.lineNumber === "number" ? `:${source.lineNumber}` : ""}`
    : "";
  return `<${source.componentName}>${loc}`;
}

function sortAndCap(
  items: AgentSnapshotIssueItem[],
  maxPerCategory: number,
): { kept: AgentSnapshotIssueItem[]; dropped: number } {
  const sorted = [...items].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  if (sorted.length <= maxPerCategory) {
    return { kept: sorted, dropped: 0 };
  }
  return {
    kept: sorted.slice(0, maxPerCategory),
    dropped: sorted.length - maxPerCategory,
  };
}

function buildAgentSnapshot(
  report: LayoutReport,
  options: AgentSnapshotOptions = {},
): AgentSnapshot {
  const rawMax = options.maxPerCategory;
  const maxPerCategory =
    typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax >= 1 ? Math.floor(rawMax) : 5;
  const includeRects = options.includeRects === true;

  const touchList = report.touchTargets ?? [];
  const contrastList = report.contrast ?? [];

  const byCategory: Record<AgentSnapshotCategory, AgentSnapshotIssueItem[]> = {
    overflow: report.overflow.map((item) => ({
      selector: item.selector,
      severity: "error",
      summary: `+${item.overflowPx}px ${item.kind === "content" ? "content" : item.kind === "document" ? "document" : item.direction}`,
      fix: item.suggestedFix,
      ...(formatCompactReact(item.reactSource)
        ? { react: formatCompactReact(item.reactSource) }
        : {}),
      ...(includeRects ? { rect: { ...item.rect } } : {}),
    })),
    sticky: report.sticky.map((item) => ({
      selector: item.selector,
      severity: "warning",
      summary: item.blockingSelector ? `${item.reason}(${item.blockingSelector})` : item.reason,
      fix: item.suggestedFix,
      ...(formatCompactReact(item.reactSource)
        ? { react: formatCompactReact(item.reactSource) }
        : {}),
    })),
    stacking: report.stacking.map((item) => ({
      selector: item.selector,
      severity: item.severity === "high" ? "error" : item.severity === "low" ? "note" : "warning",
      summary: `z:${item.zIndex} trapped=${item.trappedBySelector}(${item.trappedByProperty}:${item.trappedByValue})`,
      fix: item.suggestedFix,
      ...(formatCompactReact(item.reactSource)
        ? { react: formatCompactReact(item.reactSource) }
        : {}),
    })),
    cls: report.cls.map((item) => {
      const primary = item.sources[0];
      return {
        selector: primary?.selector ?? "document",
        severity: item.value >= 0.1 ? "error" : "warning",
        summary: `cls=${item.value.toFixed(3)}${primary ? ` dy=${primary.dy}` : ""}`,
        fix: item.suggestedFix,
        ...(primary && formatCompactReact(primary.reactSource)
          ? { react: formatCompactReact(primary.reactSource) }
          : {}),
        ...(includeRects && primary
          ? {
              rect: {
                prevX: primary.previousRect.x,
                prevY: primary.previousRect.y,
                prevW: primary.previousRect.width,
                prevH: primary.previousRect.height,
                curX: primary.currentRect.x,
                curY: primary.currentRect.y,
                curW: primary.currentRect.width,
                curH: primary.currentRect.height,
              },
            }
          : {}),
      };
    }),
    touchTargets: touchList.map((item) => ({
      selector: item.selector,
      severity: item.severity,
      summary: `${item.width}x${item.height}<${item.minRequired}${item.crowded ? ` crowded(${item.nearestNeighborGapPx}px)` : ""}`,
      fix: item.suggestedFix,
      ...(formatCompactReact(item.reactSource)
        ? { react: formatCompactReact(item.reactSource) }
        : {}),
      ...(includeRects ? { rect: { width: item.width, height: item.height } } : {}),
    })),
    contrast: contrastList.map((item) => ({
      selector: item.selector,
      severity: item.contrastRatio < 3 ? "error" : "warning",
      summary: `${item.contrastRatio.toFixed(2)}<${item.requiredRatio} ${item.foregroundColor}/${item.backgroundColor}->${item.suggestedColor}`,
      fix: item.suggestedFix,
      ...(formatCompactReact(item.reactSource)
        ? { react: formatCompactReact(item.reactSource) }
        : {}),
    })),
  };

  let errorCount = 0;
  let warningCount = 0;
  let noteCount = 0;
  const topIssues: AgentSnapshot["topIssues"] = {};
  const truncated: AgentSnapshot["truncated"] = {};

  const order: AgentSnapshotCategory[] = [
    "overflow",
    "sticky",
    "stacking",
    "cls",
    "touchTargets",
    "contrast",
  ];

  for (const cat of order) {
    const list = byCategory[cat];
    if (list.length === 0) continue;
    for (const item of list) {
      if (item.severity === "error") errorCount++;
      else if (item.severity === "warning") warningCount++;
      else noteCount++;
    }
    const { kept, dropped } = sortAndCap(list, maxPerCategory);
    topIssues[cat] = kept;
    if (dropped > 0) truncated[cat] = dropped;
  }
  const omittedContent = report.omittedContentOverflows;
  if (typeof omittedContent === "number" && Number.isFinite(omittedContent) && omittedContent > 0) {
    truncated.overflow = (truncated.overflow ?? 0) + Math.floor(omittedContent);
  }

  const total = errorCount + warningCount + noteCount;

  return {
    url: report.url,
    viewport: `${report.viewport.width}x${report.viewport.height}`,
    cls: Number(report.clsTotal.toFixed(3)),
    counts: {
      total,
      error: errorCount,
      warning: warningCount,
      note: noteCount,
      overflow: report.overflow.length,
      sticky: report.sticky.length,
      stacking: report.stacking.length,
      cls: report.cls.length,
      touchTargets: touchList.length,
      contrast: contrastList.length,
    },
    topIssues,
    truncated,
  };
}

function severityTag(severity: "error" | "warning" | "note"): string {
  return severity === "error" ? "err" : severity === "warning" ? "warn" : "note";
}

/**
 * Formats a `LayoutReport` into a token-efficient snapshot optimized for LLM context budgets
 * (severity counts, top N issues per category with selector, concise fix, and React file:line;
 * no raw rect dumps unless `includeRects: true`).
 */
export function formatAgentSnapshot(
  report: LayoutReport,
  options: AgentSnapshotOptions = {},
): string {
  const snapshot = buildAgentSnapshot(report, options);

  if (options.format === "json") {
    return JSON.stringify(snapshot);
  }

  if (snapshot.counts.total === 0) {
    return toSingleLine(
      `url: ${snapshot.url} | vp: ${snapshot.viewport} | cls: ${snapshot.cls.toFixed(3)} | total: 0 (clean)`,
    );
  }

  const lines: string[] = [
    `url: ${snapshot.url} | vp: ${snapshot.viewport} | cls: ${snapshot.cls.toFixed(3)} | total: ${snapshot.counts.total} (err:${snapshot.counts.error} warn:${snapshot.counts.warning} note:${snapshot.counts.note})`,
    `counts: overflow=${snapshot.counts.overflow} sticky=${snapshot.counts.sticky} stacking=${snapshot.counts.stacking} cls=${snapshot.counts.cls} touch=${snapshot.counts.touchTargets} contrast=${snapshot.counts.contrast}`,
  ];

  const labels: Array<[AgentSnapshotCategory, string]> = [
    ["overflow", "overflow"],
    ["sticky", "sticky"],
    ["stacking", "stacking"],
    ["cls", "cls"],
    ["touchTargets", "touchTargets"],
    ["contrast", "contrast"],
  ];

  for (const [key, label] of labels) {
    const items = snapshot.topIssues[key];
    if (!items || items.length === 0) continue;
    lines.push(`${label} (${snapshot.counts[key]}):`);
    for (const item of items) {
      const reactPart = item.react ? ` ${item.react}` : "";
      const rectPart = item.rect ? ` rect=${JSON.stringify(item.rect)}` : "";
      lines.push(
        `  - [${severityTag(item.severity)}] ${item.selector} ${item.summary}${reactPart}${rectPart} | fix: ${item.fix}`,
      );
    }
    const dropped = snapshot.truncated[key];
    if (dropped) {
      lines.push(`  ... (+${dropped} more)`);
    }
  }

  return lines.map((line) => toSingleLine(line)).join("\n");
}
