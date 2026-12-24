import type { LayoutReport } from "../types";
import { formatForAgent } from "./agent-format";
import type { BaselineVerdict } from "./baseline";
import { redactUrlCredentials, toSingleLine } from "./text-safety";
import { countBlockingIssues, isLayoutReportFailing, type LayoutVerdictOptions } from "./verdict";

/**
 * Configuration options for `formatGitHubPrComment`.
 */
export interface GitHubPrCommentOptions {
  /** Target URL shown in the PR comment summary header. Defaults to the first report URL. */
  url?: string;
  /** Maximum allowed CLS session score before marking a viewport as failed. Defaults to `0.1`. */
  maxCls?: number;
  /** Optional category failure overrides (e.g. `{ touchTargets: true, contrast: true }`). */
  failOn?: LayoutVerdictOptions["failOn"];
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
  /**
   * Maximum findings per category listed in the diagnostics block (see `formatForAgent`).
   * Defaults to unlimited (the `maxChars` cap still applies).
   */
  maxPerCategory?: number;
  /**
   * Maximum length of the whole comment in characters. GitHub rejects issue/PR comments longer
   * than 65,536 characters, so the diagnostics block is truncated (the summary table is always
   * kept) to stay under this limit. Defaults to `60000`.
   */
  maxChars?: number;
  /**
   * Result of `compareWithBaseline(baseline, reports, ...)`. When set, the pass/fail header and
   * per-viewport status follow the baseline verdict (only NEW blocking findings fail) and a
   * `New` column is added. Since `1.6.0`.
   */
  baseline?: BaselineVerdict;
  /**
   * The run wrote a new baseline (`--update-baseline`) instead of gating. The header reads
   * "Baseline updated" (never "Failed") and viewports with blocking findings are marked
   * "Recorded", because those findings are now the known baseline. Ignored when `baseline` is set.
   * Since `1.6.0`.
   */
  baselineUpdated?: boolean;
}

const DEFAULT_MAX_COMMENT_CHARS = 60_000;
const MIN_MAX_COMMENT_CHARS = 2_000;

function sanitizeInlineText(value: string): string {
  return toSingleLine(value).trim();
}

function sanitizeInlineCode(value: string): string {
  return sanitizeInlineText(value).replace(/`/g, "'");
}

function sanitizeImageUrl(rawUrl: string): string | null {
  const cleaned = sanitizeInlineText(rawUrl);
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href
      .replace(/\(/g, "%28")
      .replace(/\)/g, "%29")
      .replace(/</g, "%3C")
      .replace(/>/g, "%3E");
  } catch {
    return null;
  }
}

function pickSafeCodeFence(content: string): string {
  let maxRun = 2;
  let current = 0;
  for (let i = 0; i < content.length; i++) {
    if (content[i] === "`") {
      current++;
      if (current > maxRun) maxRun = current;
    } else {
      current = 0;
    }
  }
  return "`".repeat(maxRun + 1);
}

function isReportFailed(
  report: LayoutReport,
  maxCls: number,
  failOn?: LayoutVerdictOptions["failOn"],
): boolean {
  return isLayoutReportFailing(report, { maxCls, failOn });
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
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
  const title = sanitizeInlineText(options.title ?? "") || "layout-scan";
  const maxCls = options.maxCls ?? 0.1;
  const failOn = options.failOn;

  if (reportList.length === 0) {
    return `## ⚠️ ${title} — No Reports\n\nNo layout audit reports were provided.`;
  }

  const targetUrl = sanitizeInlineCode(
    redactUrlCredentials(options.url || reportList[0]?.url || ""),
  );
  const baseline = options.baseline;
  const baselineUpdated = !baseline && options.baselineUpdated === true;
  const baselineEntryFor = (report: LayoutReport, index: number) => {
    const viewport = `${report.viewport.width}x${report.viewport.height}`;
    const byIndex = baseline?.perViewport?.[index];
    return byIndex && byIndex.viewport === viewport
      ? byIndex
      : baseline?.perViewport?.find((entry) => entry.viewport === viewport);
  };
  const anyFailed = baseline
    ? !baseline.passed
    : baselineUpdated
      ? false
      : reportList.some((report) => isReportFailed(report, maxCls, failOn));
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
  const statusHeader = anyFailed
    ? `## ❌ ${title} Failed`
    : baselineUpdated
      ? `## ✅ ${title} Baseline updated`
      : `## ✅ ${title} Passed`;

  const lines: string[] = [statusHeader];

  const metaParts: string[] = [];
  if (targetUrl) {
    metaParts.push(`**URL:** \`${targetUrl}\``);
  }
  metaParts.push(`**Max CLS:** \`${maxCls}\``);
  metaParts.push(
    `**Summary:** ${plural(totalIssues, "issue")} across ${plural(reportList.length, "viewport")}${informational > 0 ? ` (+${informational} informational)` : ""}`,
  );
  if (baseline) {
    metaParts.push(
      `**Baseline:** ${plural(baseline.newBlockingIssues, "new blocking issue")} (known findings are tolerated)`,
    );
  } else if (baselineUpdated) {
    metaParts.push(
      `**Baseline:** updated; ${plural(totalIssues, "current blocking issue")} recorded as known`,
    );
  }
  lines.push("", metaParts.join(" · "));

  const showA11yColumns =
    failOn?.touchTargets === true ||
    failOn?.contrast === true ||
    reportList.some(
      (report) => (report.touchTargets?.length ?? 0) > 0 || (report.contrast?.length ?? 0) > 0,
    );

  const newHeader = baseline ? " New |" : "";
  const newAlign = baseline ? " ---: |" : "";
  if (showA11yColumns) {
    lines.push(
      "",
      `| Viewport | CLS | Overflow | Sticky | Stacking | Touch | Contrast |${newHeader} Status |`,
      `| --- | ---: | ---: | ---: | ---: | ---: | ---: |${newAlign} --- |`,
    );
  } else {
    lines.push(
      "",
      `| Viewport | CLS | Overflow | Sticky | Stacking |${newHeader} Status |`,
      `| --- | ---: | ---: | ---: | ---: |${newAlign} --- |`,
    );
  }

  reportList.forEach((report, index) => {
    const entry = baseline ? baselineEntryFor(report, index) : undefined;
    const failed = baseline
      ? (entry?.newBlockingIssues ?? 0) > 0
      : isReportFailed(report, maxCls, failOn);
    const viewportLabel = `${Number(report.viewport.width)}x${Number(report.viewport.height)}`;
    const statusLabel = failed ? (baselineUpdated ? "📝 Recorded" : "❌ Fail") : "✅ Pass";
    const newCell = baseline ? ` ${entry?.newBlockingIssues ?? 0} |` : "";
    if (showA11yColumns) {
      lines.push(
        `| ${viewportLabel} | ${Number(report.clsTotal).toFixed(3)} | ${report.overflow.length} | ${report.sticky.length} | ${report.stacking.length} | ${report.touchTargets?.length ?? 0} | ${report.contrast?.length ?? 0} |${newCell} ${statusLabel} |`,
      );
    } else {
      lines.push(
        `| ${viewportLabel} | ${Number(report.clsTotal).toFixed(3)} | ${report.overflow.length} | ${report.sticky.length} | ${report.stacking.length} |${newCell} ${statusLabel} |`,
      );
    }
  });

  const safeScreenshotUrl = options.screenshotUrl ? sanitizeImageUrl(options.screenshotUrl) : null;
  const screenshotArtifactName = options.screenshotArtifactName
    ? sanitizeInlineCode(options.screenshotArtifactName)
    : "";
  if (safeScreenshotUrl) {
    lines.push("", `![Layout Scan](${safeScreenshotUrl})`);
  } else if (screenshotArtifactName) {
    lines.push(
      "",
      `📎 Annotated screenshot saved as build artifact \`${screenshotArtifactName}\`.`,
    );
  }

  const fullDiagnostics = reportList
    .map((report) => formatForAgent(report, { maxPerCategory: options.maxPerCategory }))
    .join("\n\n");
  const fence = pickSafeCodeFence(fullDiagnostics);
  const rawMaxChars = options.maxChars;
  const maxChars =
    typeof rawMaxChars === "number" && Number.isFinite(rawMaxChars)
      ? Math.max(MIN_MAX_COMMENT_CHARS, Math.floor(rawMaxChars))
      : DEFAULT_MAX_COMMENT_CHARS;
  const informationalSuffix = informational > 0 ? `, ${informational} informational` : "";
  const detailsSummary = anyFailed
    ? `Agent CSS Fixes & Diagnostics (${plural(totalIssues, "issue")}${informationalSuffix})`
    : `Layout Scan Diagnostics (${plural(totalIssues, "issue")}${informationalSuffix})`;

  const head = lines.join("\n");
  const wrapperLength =
    head.length +
    `\n\n<details>\n<summary>${detailsSummary}</summary>\n\n${fence}text\n\n${fence}\n\n</details>`
      .length;
  let agentDiagnostics = fullDiagnostics;
  if (wrapperLength + agentDiagnostics.length > maxChars) {
    const notice = `\n... diagnostics truncated (${fullDiagnostics.length} chars total) to fit the GitHub comment size limit; use --format json or sarif for the full report.`;
    const budget = Math.max(0, maxChars - wrapperLength - notice.length);
    const cut = fullDiagnostics.slice(0, budget);
    const lastNewline = cut.lastIndexOf("\n");
    agentDiagnostics = `${lastNewline > 0 ? cut.slice(0, lastNewline) : cut}${notice}`;
  }

  lines.push(
    "",
    "<details>",
    `<summary>${detailsSummary}</summary>`,
    "",
    `${fence}text`,
    agentDiagnostics,
    fence,
    "",
    "</details>",
  );

  return lines.join("\n");
}
