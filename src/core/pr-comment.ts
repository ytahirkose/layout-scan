import { formatForAgent } from './agent-format';
import { countBlockingIssues, isLayoutReportFailing } from './verdict';
import type { LayoutReport } from '../types';

/**
 * Configuration options for `formatGitHubPrComment`.
 */
export interface GitHubPrCommentOptions {
  /** Target URL shown in the PR comment summary header. Defaults to the first report URL. */
  url?: string;
  /** Maximum allowed CLS session score before marking a viewport as failed. Defaults to `0.1`. */
  maxCls?: number;
  /**
   * Optional screenshot image URL embedded as `![Layout Scan](screenshotUrl)`. Must be reachable
   * from GitHub (e.g. an uploaded artifact/CDN URL); a local file path renders as a broken image.
   */
  screenshotUrl?: string;
  /**
   * Optional screenshot artifact name mentioned as text (e.g. `layout-report.png`) when no
   * `screenshotUrl` is available.
   */
  screenshotArtifactName?: string;
  /** Custom heading title prefix. Defaults to `'layout-scan'`. */
  title?: string;
}

function isReportFailed(report: LayoutReport, maxCls: number): boolean {
  return isLayoutReportFailing(report, { maxCls });
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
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
  // Count only findings that fail the gate; sub-threshold CLS shifts and latent stacking traps are
  // reported separately as informational so the summary never contradicts the pass/fail header.
  const totalIssues = reportList.reduce(
    (sum, report) => sum + countBlockingIssues(report, { maxCls }),
    0,
  );
  const informational = reportList.reduce(
    (sum, report) => sum + Math.max(0, report.totalIssues - countBlockingIssues(report, { maxCls })),
    0,
  );
  const statusHeader = anyFailed ? `## ❌ ${title} Failed` : `## ✅ ${title} Passed`;

  const lines: string[] = [statusHeader];

  const metaParts: string[] = [];
  if (targetUrl) {
    metaParts.push(`**URL:** \`${targetUrl}\``);
  }
  metaParts.push(`**Max CLS:** \`${maxCls}\``);
  metaParts.push(
    `**Summary:** ${plural(totalIssues, 'issue')} across ${plural(reportList.length, 'viewport')}${informational > 0 ? ` (+${informational} informational)` : ''}`,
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
  const screenshotArtifactName = options.screenshotArtifactName?.trim();
  if (screenshotUrl) {
    lines.push('', `![Layout Scan](${screenshotUrl})`);
  } else if (screenshotArtifactName) {
    lines.push('', `📎 Annotated screenshot saved as build artifact \`${screenshotArtifactName}\`.`);
  }

  const agentDiagnostics = reportList.map((report) => formatForAgent(report)).join('\n\n');
  const informationalSuffix = informational > 0 ? `, ${informational} informational` : '';
  const detailsSummary = anyFailed
    ? `Agent CSS Fixes & Diagnostics (${plural(totalIssues, 'issue')}${informationalSuffix})`
    : `Layout Scan Diagnostics (${plural(totalIssues, 'issue')}${informationalSuffix})`;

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
