import { formatForAgent } from './agent-format';
import {
  countBlockingIssues,
  isLayoutReportFailing,
  type LayoutVerdictOptions,
} from './verdict';
import type { LayoutReport } from '../types';

/**
 * Configuration options for `formatGitHubPrComment`.
 */
export interface GitHubPrCommentOptions {
  /** Target URL shown in the PR comment summary header. Defaults to the first report URL. */
  url?: string;
  /** Maximum allowed CLS session score before marking a viewport as failed. Defaults to `0.1`. */
  maxCls?: number;
  /** Optional category failure overrides (e.g. `{ touchTargets: true, contrast: true }`). */
  failOn?: LayoutVerdictOptions['failOn'];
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

function sanitizeInlineText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function sanitizeInlineCode(value: string): string {
  return sanitizeInlineText(value).replace(/`/g, "'");
}

function sanitizeImageUrl(rawUrl: string): string | null {
  const cleaned = sanitizeInlineText(rawUrl);
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/</g, '%3C').replace(/>/g, '%3E');
  } catch {
    return null;
  }
}

function pickSafeCodeFence(content: string): string {
  let maxRun = 2;
  let current = 0;
  for (let i = 0; i < content.length; i++) {
    if (content[i] === '`') {
      current++;
      if (current > maxRun) maxRun = current;
    } else {
      current = 0;
    }
  }
  return '`'.repeat(maxRun + 1);
}

function isReportFailed(
  report: LayoutReport,
  maxCls: number,
  failOn?: LayoutVerdictOptions['failOn'],
): boolean {
  return isLayoutReportFailing(report, { maxCls, failOn });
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
  const title = sanitizeInlineText(options.title ?? '') || 'layout-scan';
  const maxCls = options.maxCls ?? 0.1;
  const failOn = options.failOn;

  if (reportList.length === 0) {
    return `## ⚠️ ${title} — No Reports\n\nNo layout audit reports were provided.`;
  }

  const targetUrl = sanitizeInlineCode(options.url ?? '') || sanitizeInlineCode(reportList[0]?.url ?? '');
  const anyFailed = reportList.some((report) => isReportFailed(report, maxCls, failOn));
  // Count only findings that fail the gate; sub-threshold CLS shifts, latent stacking traps,
  // and opt-in a11y findings are reported separately as informational.
  const totalIssues = reportList.reduce(
    (sum, report) => sum + countBlockingIssues(report, { maxCls, failOn }),
    0,
  );
  const informational = reportList.reduce(
    (sum, report) =>
      sum + Math.max(0, report.totalIssues - countBlockingIssues(report, { maxCls, failOn })),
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

  const showA11yColumns =
    failOn?.touchTargets === true ||
    failOn?.contrast === true ||
    reportList.some(
      (report) => (report.touchTargets?.length ?? 0) > 0 || (report.contrast?.length ?? 0) > 0,
    );

  if (showA11yColumns) {
    lines.push(
      '',
      '| Viewport | CLS | Overflow | Sticky | Stacking | Touch | Contrast | Status |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
    );
  } else {
    lines.push(
      '',
      '| Viewport | CLS | Overflow | Sticky | Stacking | Status |',
      '| --- | ---: | ---: | ---: | ---: | --- |',
    );
  }

  for (const report of reportList) {
    const failed = isReportFailed(report, maxCls, failOn);
    const viewportLabel = `${report.viewport.width}x${report.viewport.height}`;
    const statusLabel = failed ? '❌ Fail' : '✅ Pass';
    if (showA11yColumns) {
      lines.push(
        `| ${viewportLabel} | ${report.clsTotal.toFixed(3)} | ${report.overflow.length} | ${report.sticky.length} | ${report.stacking.length} | ${report.touchTargets?.length ?? 0} | ${report.contrast?.length ?? 0} | ${statusLabel} |`,
      );
    } else {
      lines.push(
        `| ${viewportLabel} | ${report.clsTotal.toFixed(3)} | ${report.overflow.length} | ${report.sticky.length} | ${report.stacking.length} | ${statusLabel} |`,
      );
    }
  }

  const safeScreenshotUrl = options.screenshotUrl ? sanitizeImageUrl(options.screenshotUrl) : null;
  const screenshotArtifactName = options.screenshotArtifactName
    ? sanitizeInlineCode(options.screenshotArtifactName)
    : '';
  if (safeScreenshotUrl) {
    lines.push('', `![Layout Scan](${safeScreenshotUrl})`);
  } else if (screenshotArtifactName) {
    lines.push('', `📎 Annotated screenshot saved as build artifact \`${screenshotArtifactName}\`.`);
  }

  const agentDiagnostics = reportList.map((report) => formatForAgent(report)).join('\n\n');
  const fence = pickSafeCodeFence(agentDiagnostics);
  const informationalSuffix = informational > 0 ? `, ${informational} informational` : '';
  const detailsSummary = anyFailed
    ? `Agent CSS Fixes & Diagnostics (${plural(totalIssues, 'issue')}${informationalSuffix})`
    : `Layout Scan Diagnostics (${plural(totalIssues, 'issue')}${informationalSuffix})`;

  lines.push(
    '',
    '<details>',
    `<summary>${detailsSummary}</summary>`,
    '',
    `${fence}text`,
    agentDiagnostics,
    fence,
    '',
    '</details>',
  );

  return lines.join('\n');
}
