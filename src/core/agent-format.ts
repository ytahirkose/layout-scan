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
  const header = `[layout-scan] ${report.url} — ${report.totalIssues} issue(s) (CLS: ${report.clsTotal.toFixed(3)}, Overflow: ${report.overflow.length}, Sticky: ${report.sticky.length}, Stacking: ${report.stacking.length}) | viewport ${report.viewport.width}x${report.viewport.height}`;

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
      lines.push(
        `- ${item.selector} | +${item.overflowPx}px (${item.direction}, rect.right=${item.rect.right} > ${item.viewportWidth})${formatReactTag(item.reactSource)}`,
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
      lines.push(
        `- ${item.selector} (z-index: ${item.zIndex})${formatReactTag(item.reactSource)} | trapped by ${item.trappedBySelector} (${item.trappedByProperty}: ${item.trappedByValue}, z-index: ${item.trappedByZIndex})${formatReactTag(item.trappedByReactSource)}`,
        `  fix: ${item.suggestedFix}`,
      );
    }
  }

  return lines.join('\n');
}
