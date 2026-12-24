import fs from "node:fs";
import path from "node:path";
import { stopAllLiveBrowsers } from "./cli/browser/cleanup";
import { runCliAsync, writeCliResult } from "./cli/commands";
import { EXIT_ERROR } from "./cli/exit-codes";
import { parseMcpArgs } from "./cli/mcp/policy";
import { startMcpStdioServer } from "./cli/mcp/server";
import { sanitizeErrorText } from "./core/text-safety";

export { type CheckOutputFormat, checkSelectorSyntax } from "./cli/args";
export {
  blockedRequestLabel,
  createRequestPausedHandler,
  formatBlockedWarning,
  isBrowserServiceLabel,
} from "./cli/browser/allowlist";
export { auditUrlWithBrowser } from "./cli/browser/audit";
export { buildCdpLaunchArgs, isSandboxRequested } from "./cli/browser/launch";
export { assertNavigationOk } from "./cli/browser/navigation";
export { runCli, runCliAsync, writeCliResult } from "./cli/commands";
export { auditDeadlineMs, evaluateWithDeadline, withDeadline } from "./cli/deadline";
export { buildBookmarklet } from "./cli/help";
export { parseMcpArgs } from "./cli/mcp/policy";
export { handleMcpMessage } from "./cli/mcp/protocol";
export { startMcpStdioServer } from "./cli/mcp/server";
export type { JsonRpcRequest, JsonRpcResponse, McpServerDeps } from "./cli/mcp/types";
export type {
  AuditUrlOptions,
  AuditUrlResult,
  CliResult,
  CliRuntimeDeps,
  ViewportSpec,
} from "./cli/types";
export { normalizeCheckUrl } from "./cli/url";
export { parseViewportSpec } from "./cli/viewports";
export { createRequestGuard, normalizeHostList } from "./core/host-allowlist";

/**
 * Detects direct CLI execution reliably even when invoked via symlinks (`.bin/layout-scan`).
 */
export function isDirectCliExecution(
  argv1: string | undefined = typeof process !== "undefined" && Array.isArray(process.argv)
    ? process.argv[1]
    : undefined,
  isRequireMain: boolean = typeof require !== "undefined" &&
    typeof module !== "undefined" &&
    require.main === module,
): boolean {
  if (isRequireMain) return true;
  if (typeof argv1 !== "string" || !argv1) return false;
  const isCliFile = (filePath: string): boolean => {
    const base = path.basename(filePath);
    return base === "cli.cjs" || base === "cli.js" || base === "cli.ts";
  };
  try {
    const resolved = fs.realpathSync(argv1);
    return isCliFile(resolved);
  } catch {
    return isCliFile(argv1);
  }
}

if (isDirectCliExecution()) {
  // The reader of stdout went away (an MCP client that quit, `| head`): stop any audit browser
  // and exit quietly instead of crashing with an EPIPE stack trace.
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    void stopAllLiveBrowsers().finally(() => process.exit(process.exitCode ?? 0));
  });
  const argv = process.argv.slice(2);
  if (argv[0] === "mcp") {
    const parsedMcp = parseMcpArgs(argv.slice(1));
    if (parsedMcp.ok && parsedMcp.help) {
      process.stdout.write(parsedMcp.help);
    } else if (!parsedMcp.ok) {
      // invalid or unknown option, or an invalid allowlist entry: fail closed at startup
      process.stderr.write(`[layout-scan] Error: ${sanitizeErrorText(parsedMcp.error)}\n`);
      process.exitCode = EXIT_ERROR;
    } else {
      void startMcpStdioServer(process.stdin, process.stdout, parsedMcp.deps).then(() => {
        // stdin closed and all answers written: exit after stdout is flushed.
        process.stdout.write("", () => process.exit(process.exitCode ?? 0));
      });
    }
  } else {
    void runCliAsync(argv).then(
      (result) => {
        writeCliResult(result);
      },
      (error: unknown) => {
        const msg = sanitizeErrorText(error instanceof Error ? error.message : String(error));
        process.stderr.write(`[layout-scan] Error: ${msg}\n`);
        process.exitCode = EXIT_ERROR;
      },
    );
  }
}
