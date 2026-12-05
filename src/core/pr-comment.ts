import { formatForAgent } from './agent-format';
import type { LayoutReport } from '../types';

/**
 * Configuration options for `formatGitHubPrComment`.
 */
export interface GitHubPrCommentOptions {
  /** Target URL shown in the PR comment summary header. Defaults to the first report URL. */
  url?: string;
  /** Maximum allowed CLS session score before marking a viewport as failed. Defaults to `0.1`. */
  maxCls?: number;
  /** Optional screenshot image URL or path embedded as `![Layout Scan](screenshotUrl)`. */
  screenshotUrl?: string;
  /** Custom heading title prefix. Defaults to `'layout-scan'`. */
  title?: string;
}

function isClsFailed(clsTotal: number, maxCls: number): boolean {
  return maxCls === 0 ? clsTotal > 0 : clsTotal > maxCls;
}

function isReportFailed(report: LayoutReport, maxCls: number): boolean {
  return (
    report.overflow.length > 0 ||
    report.sticky.length > 0 ||
    report.stacking.length > 0 ||
    isClsFailed(report.clsTotal, maxCls)
  );
}

/**
 * Formats one or more `LayoutReport` objects as clean GitHub Pull Request Markdown
 * containing a pass/fail header, viewport summary table, optional annotated screenshot embed,
 * and collapsible `<details>` block with `formatForAgent(...)` root-cause CSS fixes.
 */
export function formatGitHubPrComment(
  reports: LayoutReport | LayoutReport[],
  options: GitHubPrCommentOptions = {},
): string {
  const reportList = Array.isArray(reports) ? reports : [reports];
  const title = options.title?.trim() || 'layout-scan';
  const maxCls = options.maxCls ?? 0.1;

  if (reportList.length === 0) {
    return `## ⚠️ ${title} — No Reports\n\nNo layout audit reports were provided.`;
  }

  const targetUrl = options.url?.trim() || reportList[0]?.url || '';
  const anyFailed = reportList.some((report) => isReportFailed(report, maxCls));
  const totalIssues = reportList.reduce((sum, report) => sum + report.totalIssues, 0);
  const statusHeader = anyFailed ? `## ❌ ${title} Failed` : `## ✅ ${title} Passed`;

  const lines: string[] = [statusHeader];

  const metaParts: string[] = [];
  if (targetUrl) {
    metaParts.push(`**URL:** \`${targetUrl}\``);
  }
  metaParts.push(`**Max CLS:** \`${maxCls}\``);
  metaParts.push(
    `**Summary:** ${totalIssues} issue${totalIssues === 1 ? '' : 's'} across ${reportList.length} viewport${reportList.length === 1 ? '' : 's'}`,
  );
  lines.push('', metaParts.join(' · '));

  lines.push(
    '',
    '| Viewport | CLS | Overflow | Sticky | Stacking | Status |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
  );

  for (const report of reportList) {
    const failed = isReportFailed(report, maxCls);
    const viewportLabel = `${report.viewport.width}x${report.viewport.height}`;
    const statusLabel = failed ? '❌ Fail' : '✅ Pass';
    lines.push(
      `| ${viewportLabel} | ${report.clsTotal.toFixed(3)} | ${report.overflow.length} | ${report.sticky.length} | ${report.stacking.length} | ${statusLabel} |`,
    );
  }

  const screenshotUrl = options.screenshotUrl?.trim();
  if (screenshotUrl) {
    lines.push('', `![Layout Scan](${screenshotUrl})`);
  }

  const agentDiagnostics = reportList.map((report) => formatForAgent(report)).join('\n\n');
  const detailsSummary = anyFailed
    ? `Agent CSS Fixes & Diagnostics (${totalIssues} issue${totalIssues === 1 ? '' : 's'})`
    : 'Layout Scan Diagnostics (0 issues)';

  lines.push(
    '',
    '<details>',
    `<summary>${detailsSummary}</summary>`,
    '',
    '```text',
    agentDiagnostics,
    '```',
    '',
    '</details>',
  );

  return lines.join('\n');
}
