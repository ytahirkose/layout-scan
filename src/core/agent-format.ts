import type { LayoutReport, ReactSourceInfo } from "../types";
import { safeReactSource, toSingleLine } from "./text-safety";

/**
 * Options for `formatForAgent`.
 */
export interface FormatForAgentOptions {
  /**
   * Maximum findings listed per category (the header still shows the full counts, and a
   * `... and N more` line is added). Defaults to unlimited. Use it to keep LLM prompts, test
   * failure messages, and PR comments small on pages with thousands of findings.
   */
  maxPerCategory?: number;
}

function formatReactTag(rawSource?: ReactSourceInfo): string {
  const source = safeReactSource(rawSource);
  if (!source) return "";
  const location = source.fileName
    ? ` (${source.fileName}${typeof source.lineNumber === "number" ? `:${source.lineNumber}` : ""})`
    : "";
  return ` | React: <${source.componentName}>${location}`;
}

/**
 * Formats a `LayoutReport` into a compact, structured diagnostic summary optimized
 * for pasting directly into AI coding agents (Claude Code, Cursor, Codex).
 */
export function formatForAgent(report: LayoutReport, options: FormatForAgentOptions = {}): string {
  const rawMax = options.maxPerCategory;
  const maxPerCategory =
    typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax >= 1
      ? Math.floor(rawMax)
      : Infinity;
  const capped = <T>(items: readonly T[]): T[] =>
    items.length > maxPerCategory ? items.slice(0, maxPerCategory) : [...items];
  const moreLine = (total: number): string[] =>
    total > maxPerCategory
      ? [
          `- ... and ${total - maxPerCategory} more (use --format json / get_layout_snapshot for the full list)`,
        ]
      : [];
  const touchTargets = report.touchTargets ?? [];
  const contrast = report.contrast ?? [];
  const a11ySummary =
    touchTargets.length > 0 || contrast.length > 0
      ? `, Touch: ${touchTargets.length}, Contrast: ${contrast.length}`
      : "";
  const header = `[layout-scan] ${report.url} — ${report.totalIssues} issue(s) (CLS: ${report.clsTotal.toFixed(3)}, Overflow: ${report.overflow.length}, Sticky: ${report.sticky.length}, Stacking: ${report.stacking.length}${a11ySummary}) | viewport ${report.viewport.width}x${report.viewport.height}`;

  if (report.totalIssues === 0) {
    return `${toSingleLine(header)}\nNo layout bugs detected.`;
  }

  const lines: string[] = [header];

  if (report.cls.length > 0) {
    lines.push("", "## CLS");
    for (const item of capped(report.cls)) {
      const primary = item.sources[0];
      const target = primary
        ? `${primary.selector} [dx=${primary.dx}px, dy=${primary.dy}px]${formatReactTag(primary.reactSource)}`
        : "unknown source";
      lines.push(
        `- score=${item.value.toFixed(4)} at ${item.startTime}ms | ${target}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
    lines.push(...moreLine(report.cls.length));
  }

  if (report.overflow.length > 0) {
    lines.push("", "## OVERFLOW");
    for (const item of capped(report.overflow)) {
      const bounds =
        item.kind === "document"
          ? item.selector === "html"
            ? `page scrolls horizontally: document > ${item.viewportWidth}px, culprit not isolated`
            : `page scrolls horizontally: invisible element reaches ${item.rect.right}px > ${item.viewportWidth}px`
          : item.kind === "content"
            ? item.direction === "left"
              ? `content: right-to-left text/content left edge ${item.rect.left} < 0, box fits`
              : `content: text/content right edge ${item.rect.right} > ${item.viewportWidth}, box fits`
            : item.direction === "left"
              ? `${item.direction}, rect.left=${item.rect.left} < 0`
              : `${item.direction}, rect.right=${item.rect.right} > ${item.viewportWidth}`;
      lines.push(
        `- ${item.selector} | +${item.overflowPx}px (${bounds})${formatReactTag(item.reactSource)}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
    lines.push(...moreLine(report.overflow.length));
    const omitted = report.omittedContentOverflows;
    if (typeof omitted === "number" && Number.isFinite(omitted) && omitted > 0) {
      lines.push(
        `- ... and ${Math.floor(omitted)} more content overflows not listed (a scan keeps the 100 largest)`,
      );
    }
  }

  if (report.sticky.length > 0) {
    lines.push("", "## BROKEN STICKY");
    for (const item of capped(report.sticky)) {
      const blockerInfo = item.blockingSelector
        ? ` | blocker: ${item.blockingSelector}${item.overflowProperty ? ` (${item.overflowProperty}: ${item.overflowValue})` : ""}${formatReactTag(item.blockingReactSource)}`
        : "";
      lines.push(
        `- ${item.selector} | reason=${item.reason}${blockerInfo}${formatReactTag(item.reactSource)}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
    lines.push(...moreLine(report.sticky.length));
  }

  if (report.stacking.length > 0) {
    lines.push("", "## TRAPPED Z-INDEX");
    for (const item of capped(report.stacking)) {
      const severityPrefix =
        item.severity === "high" ? "[HIGH] " : item.severity === "low" ? "[LATENT] " : "";
      const competitorInfo = item.competitorSelector
        ? ` | covered by ${item.competitorSelector}`
        : "";
      lines.push(
        `- ${severityPrefix}${item.selector} (z-index: ${item.zIndex})${formatReactTag(item.reactSource)} | trapped by ${item.trappedBySelector} (${item.trappedByProperty}: ${item.trappedByValue}, z-index: ${item.trappedByZIndex})${formatReactTag(item.trappedByReactSource)}${competitorInfo}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
    lines.push(...moreLine(report.stacking.length));
  }

  if (touchTargets.length > 0) {
    lines.push("", "## TOUCH TARGETS");
    for (const item of capped(touchTargets)) {
      const severityPrefix = item.severity === "error" ? "[ERROR] " : "[WARN] ";
      const crowdInfo = item.crowded
        ? ` | crowded near ${item.nearestNeighborSelector} (gap ${item.nearestNeighborGapPx}px)`
        : item.spacingException
          ? " | WCAG AA ok via 24px spacing exception"
          : "";
      lines.push(
        `- ${severityPrefix}${item.selector} | ${item.width}x${item.height}px (< ${item.minRequired}px)${crowdInfo}${formatReactTag(item.reactSource)}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
    lines.push(...moreLine(touchTargets.length));
  }

  if (contrast.length > 0) {
    lines.push("", "## CONTRAST");
    for (const item of capped(contrast)) {
      lines.push(
        `- ${item.selector} | ${item.contrastRatio.toFixed(2)}:1 < ${item.requiredRatio}:1 (${item.foregroundColor} on ${item.backgroundColor}, ${item.fontSizePx}px${item.isLargeText ? " large" : ""})${formatReactTag(item.reactSource)}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
    lines.push(...moreLine(contrast.length));
  }

  // Every entry is one logical line: collapse any CR/LF/control characters coming from
  // page-controlled strings so they cannot forge extra lines (e.g. GitHub `::error` commands).
  return lines.map((line) => toSingleLine(line)).join("\n");
}
