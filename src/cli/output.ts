import path from "node:path";
import { formatForAgent } from "../core/agent-format";
import type { BaselineVerdict } from "../core/baseline";
import { formatGitHubAnnotations } from "../core/github-annotations";
import { formatGitHubPrComment } from "../core/pr-comment";
import { formatSarif } from "../core/sarif";
import type { CheckArgs } from "./args";
import type { AuditUrlResult } from "./types";

/** Renders the result of `check` in the requested `--format`, with a trailing newline. */
export function renderCheckOutput(
  parsed: CheckArgs,
  result: AuditUrlResult,
  comparison: BaselineVerdict | undefined,
  baselineSection: string,
): string {
  const setDiff = comparison ? { baseline: comparison.setDiff } : {};
  switch (parsed.format) {
    case "github":
      return `${formatGitHubAnnotations(result.reports, {
        maxCls: result.maxCls,
        failOn: parsed.checkA11y ? { touchTargets: true, contrast: true } : {},
        srcRoot: process.cwd(),
        ...setDiff,
      })}\n`;
    case "sarif":
      return toJson(formatSarif(result.reports, { srcRoot: process.cwd(), ...setDiff }));
    case "pr-comment":
      return `${formatGitHubPrComment(result.reports, {
        url: result.url || parsed.url,
        maxCls: result.maxCls,
        ...(parsed.checkA11y ? { failOn: { touchTargets: true, contrast: true } } : {}),
        ...(comparison ? { baseline: comparison } : {}),
        ...(parsed.updateBaseline ? { baselineUpdated: true } : {}),
        ...(parsed.maxPerCategory !== undefined ? { maxPerCategory: parsed.maxPerCategory } : {}),
        screenshotUrl: parsed.screenshotUrl,
        screenshotArtifactName:
          !parsed.screenshotUrl && parsed.screenshotPath
            ? path.basename(parsed.screenshotPath)
            : undefined,
      })}\n`;
    case "json":
      // Same top-level shape with or without --baseline (a single report for one viewport, the
      // { url, passed, maxCls, reports } wrapper otherwise); the baseline verdict is an extra
      // `baseline` key and never replaces `passed`.
      return toJson({
        ...(result.reports.length === 1 ? result.reports[0] : result),
        ...(comparison
          ? {
              baseline: {
                file: parsed.baselinePath,
                passed: comparison.passed,
                newBlockingIssues: comparison.newBlockingIssues,
                perViewport: comparison.perViewport,
              },
            }
          : {}),
      });
    case "agent": {
      const warnings = result.warnings?.length
        ? `\n## WARNINGS\n${result.warnings.map((w) => `- ${w}`).join("\n")}\n`
        : "";
      const reports = result.reports.map((r) =>
        formatForAgent(r, { maxPerCategory: parsed.maxPerCategory }),
      );
      return `${reports.join("\n\n")}\n${baselineSection}${warnings}`;
    }
  }
}

function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
