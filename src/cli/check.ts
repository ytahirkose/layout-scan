import fs from "node:fs";
import path from "node:path";
import { type BaselineVerdict, compareWithBaseline, parseBaselineReports } from "../core/baseline";
import { formatDiffForAgent } from "../core/diff";
import { sanitizeErrorText } from "../core/text-safety";
import type { LayoutReport } from "../types";
import { type CheckArgs, parseCheckArgs } from "./args";
import { auditUrlWithBrowser } from "./browser/audit";
import { EXIT_ERROR, EXIT_FINDINGS } from "./exit-codes";
import { HELP_TEXT } from "./help";
import { renderCheckOutput } from "./output";
import type { AuditUrlResult, CliResult, CliRuntimeDeps } from "./types";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(message: string): CliResult {
  return {
    exitCode: EXIT_ERROR,
    output: `[layout-scan] Error: ${message}\n`,
    stream: "stderr",
  };
}

function writeTextFile(file: string, text: string): void {
  const resolved = path.resolve(file);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, text, "utf8");
}

/** Reads the `--baseline` file; returns an error text when it is missing or invalid. */
function readBaseline(file: string): LayoutReport[] | string {
  try {
    return parseBaselineReports(JSON.parse(fs.readFileSync(path.resolve(file), "utf8")) as unknown);
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === "ENOENT"
      ? `baseline file not found: ${file}. Create it first with --baseline ${file} --update-baseline.`
      : `failed to read --baseline file: ${errorMessage(error)}`;
  }
}

function describeBaseline(file: string, comparison: BaselineVerdict): string {
  const parts = comparison.setDiff.diffs.map((d) => formatDiffForAgent(d.diff));
  for (const report of comparison.setDiff.unmatchedCurrent) {
    parts.push(
      `[layout-scan diff] ${report.viewport.width}x${report.viewport.height} has no baseline counterpart; all of its findings count.`,
    );
  }
  return `\n## BASELINE (${file})\n${parts.join("\n\n")}\n`;
}

/** `layout-scan check <url> [options]` (`argv` without the command name). */
export async function runCheck(argv: string[], deps: CliRuntimeDeps): Promise<CliResult> {
  const parsed = parseCheckArgs(argv);
  if (!parsed.ok) {
    return { exitCode: EXIT_ERROR, output: `${parsed.error}\n\n${HELP_TEXT}`, stream: "stderr" };
  }
  if (parsed.help) {
    return { exitCode: 0, output: HELP_TEXT };
  }

  let result: AuditUrlResult;
  try {
    result = await runCheckAudit(parsed, deps);
  } catch (error) {
    // Navigation/evaluation errors can carry page-controlled text: never let it reach a terminal raw.
    return fail(sanitizeErrorText(errorMessage(error)));
  }

  let passed = result.passed;
  let baselineSection = "";
  let baselineDiagnostics = "";
  let comparison: BaselineVerdict | undefined;

  if (parsed.baselinePath && parsed.updateBaseline) {
    try {
      writeTextFile(parsed.baselinePath, `${JSON.stringify(result, null, 2)}\n`);
    } catch (error) {
      return fail(`failed to write --baseline file: ${errorMessage(error)}`);
    }
    passed = true;
    baselineDiagnostics = `[layout-scan] Baseline updated: ${parsed.baselinePath} (${result.reports.length} viewport report(s)).\n`;
  } else if (parsed.baselinePath) {
    const baselineReports = readBaseline(parsed.baselinePath);
    if (typeof baselineReports === "string") return fail(baselineReports);
    comparison = compareWithBaseline(baselineReports, result.reports, {
      maxCls: result.maxCls,
      failOn: parsed.checkA11y ? { touchTargets: true, contrast: true } : {},
    });
    passed = comparison.passed;
    baselineSection = describeBaseline(parsed.baselinePath, comparison);
    baselineDiagnostics = `[layout-scan] Baseline ${comparison.passed ? "PASS" : "FAIL"}: ${comparison.newBlockingIssues} new blocking finding(s) vs ${parsed.baselinePath}.\n`;
  }

  const output = renderCheckOutput(parsed, result, comparison, baselineSection);
  const exitCode = passed ? 0 : EXIT_FINDINGS;
  // The agent format already prints a ## WARNINGS section on stdout.
  const warningDiagnostics = (
    parsed.format === "agent" && !parsed.outputPath ? [] : (result.warnings ?? [])
  )
    .map((w) => `[layout-scan] Warning: ${w}\n`)
    .join("");
  const diagnostics = `${warningDiagnostics}${baselineDiagnostics}`;

  if (parsed.outputPath) {
    try {
      writeTextFile(parsed.outputPath, output);
    } catch (error) {
      return fail(`failed to write --output file: ${errorMessage(error)}`);
    }
    return {
      exitCode,
      output: "",
      stream: "stdout",
      diagnostics: `${diagnostics}[layout-scan] ${passed ? "PASS" : "FAIL"} — report written to ${parsed.outputPath}\n`,
    };
  }

  return { exitCode, output, stream: "stdout", ...(diagnostics ? { diagnostics } : {}) };
}

function runCheckAudit(parsed: CheckArgs, deps: CliRuntimeDeps): Promise<AuditUrlResult> {
  const auditor = deps.auditUrl ?? auditUrlWithBrowser;
  return auditor({
    url: parsed.url,
    viewports: parsed.viewports,
    maxCls: parsed.maxCls,
    waitForClsMs: parsed.waitForClsMs,
    screenshotPath: parsed.screenshotPath,
    ...(parsed.checkA11y ? { checkA11y: true } : {}),
    ...(parsed.ignoreSelectors.length > 0 ? { ignoreSelectors: parsed.ignoreSelectors } : {}),
    ...(parsed.allowHttpErrors ? { allowHttpErrors: true } : {}),
  });
}
