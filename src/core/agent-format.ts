import type { LayoutReport, ReactSourceInfo } from '../types';

function formatReactTag(source?: ReactSourceInfo): string {
  if (!source) return '';
  const location = source.fileName
    ? ` (${source.fileName}${typeof source.lineNumber === 'number' ? `:${source.lineNumber}` : ''})`
    : '';
  return ` | React: <${source.componentName}>${location}`;
}

/**
 * Formats a `LayoutReport` into a compact, structured diagnostic summary optimized
 * for pasting directly into AI coding agents (Claude Code, Cursor, Codex).
 */
export function formatForAgent(report: LayoutReport): string {
  const touchTargets = report.touchTargets ?? [];
  const contrast = report.contrast ?? [];
  const a11ySummary =
    touchTargets.length > 0 || contrast.length > 0
      ? `, Touch: ${touchTargets.length}, Contrast: ${contrast.length}`
      : '';
  const header = `[layout-scan] ${report.url} — ${report.totalIssues} issue(s) (CLS: ${report.clsTotal.toFixed(3)}, Overflow: ${report.overflow.length}, Sticky: ${report.sticky.length}, Stacking: ${report.stacking.length}${a11ySummary}) | viewport ${report.viewport.width}x${report.viewport.height}`;

  if (report.totalIssues === 0) {
    return `${header}\nNo layout bugs detected.`;
  }

  const lines: string[] = [header];

  if (report.cls.length > 0) {
    lines.push('', '## CLS');
    for (const item of report.cls) {
      const primary = item.sources[0];
      const target = primary
        ? `${primary.selector} [dx=${primary.dx}px, dy=${primary.dy}px]${formatReactTag(primary.reactSource)}`
        : 'unknown source';
      lines.push(
        `- score=${item.value.toFixed(4)} at ${item.startTime}ms | ${target}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
  }

  if (report.overflow.length > 0) {
    lines.push('', '## OVERFLOW');
    for (const item of report.overflow) {
      const bounds =
        item.direction === 'left'
          ? `rect.left=${item.rect.left} < 0`
          : `rect.right=${item.rect.right} > ${item.viewportWidth}`;
      lines.push(
        `- ${item.selector} | +${item.overflowPx}px (${item.direction}, ${bounds})${formatReactTag(item.reactSource)}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
  }

  if (report.sticky.length > 0) {
    lines.push('', '## BROKEN STICKY');
    for (const item of report.sticky) {
      const blockerInfo = item.blockingSelector
        ? ` | blocker: ${item.blockingSelector}${item.overflowProperty ? ` (${item.overflowProperty}: ${item.overflowValue})` : ''}${formatReactTag(item.blockingReactSource)}`
        : '';
      lines.push(
        `- ${item.selector} | reason=${item.reason}${blockerInfo}${formatReactTag(item.reactSource)}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
  }

  if (report.stacking.length > 0) {
    lines.push('', '## TRAPPED Z-INDEX');
    for (const item of report.stacking) {
      const severityPrefix =
        item.severity === 'high' ? '[HIGH] ' : item.severity === 'low' ? '[LATENT] ' : '';
      const competitorInfo = item.competitorSelector
        ? ` | covered by ${item.competitorSelector}`
        : '';
      lines.push(
        `- ${severityPrefix}${item.selector} (z-index: ${item.zIndex})${formatReactTag(item.reactSource)} | trapped by ${item.trappedBySelector} (${item.trappedByProperty}: ${item.trappedByValue}, z-index: ${item.trappedByZIndex})${formatReactTag(item.trappedByReactSource)}${competitorInfo}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
  }

  if (touchTargets.length > 0) {
    lines.push('', '## TOUCH TARGETS');
    for (const item of touchTargets) {
      const severityPrefix = item.severity === 'error' ? '[ERROR] ' : '[WARN] ';
      const crowdInfo = item.crowded
        ? ` | crowded near ${item.nearestNeighborSelector} (gap ${item.nearestNeighborGapPx}px)`
        : item.spacingException
          ? ' | WCAG AA ok via 24px spacing exception'
          : '';
      lines.push(
        `- ${severityPrefix}${item.selector} | ${item.width}x${item.height}px (< ${item.minRequired}px)${crowdInfo}${formatReactTag(item.reactSource)}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
  }

  if (contrast.length > 0) {
    lines.push('', '## CONTRAST');
    for (const item of contrast) {
      lines.push(
        `- ${item.selector} | ${item.contrastRatio.toFixed(2)}:1 < ${item.requiredRatio}:1 (${item.foregroundColor} on ${item.backgroundColor}, ${item.fontSizePx}px${item.isLargeText ? ' large' : ''})${formatReactTag(item.reactSource)}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
  }

  return lines.join('\n');
}
