import { sanitizeErrorText } from "../core/text-safety";
import { LAYOUT_SCAN_VERSION } from "../core/version";
import { runCheck } from "./check";
import { EXIT_ERROR } from "./exit-codes";
import {
  AGENT_PROMPT_TEXT,
  buildBookmarklet,
  buildCiSnippet,
  HELP_TEXT,
  SNIPPET_TEXT,
} from "./help";
import type { CliResult, CliRuntimeDeps } from "./types";

/**
 * Resolves synchronous CLI flags (`--version`, `--snippet`, `--ci`, `--agent-prompt`, `--bookmarklet`, `--help`).
 */
export function runCli(argv: string[]): CliResult {
  const args = new Set(argv);

  if (args.has("--version") || args.has("-v")) {
    return { exitCode: 0, output: `layout-scan v${LAYOUT_SCAN_VERSION}\n` };
  }
  if (args.has("--snippet")) {
    return { exitCode: 0, output: SNIPPET_TEXT };
  }
  if (args.has("--ci")) {
    return { exitCode: 0, output: buildCiSnippet() };
  }
  if (args.has("--agent-prompt")) {
    return { exitCode: 0, output: AGENT_PROMPT_TEXT };
  }
  if (args.has("--bookmarklet")) {
    return { exitCode: 0, output: `${buildBookmarklet()}\n` };
  }
  if (args.has("--help") || args.has("-h") || argv.length === 0) {
    return { exitCode: 0, output: HELP_TEXT };
  }

  const unknown = argv.find((a) => a.startsWith("-")) ?? argv[0];
  return {
    exitCode: EXIT_ERROR,
    output: `Unknown option: ${unknown}\n\n${HELP_TEXT}`,
    stream: "stderr",
  };
}

/**
 * Executes full CLI commands including `check <url>` (async browser audit) and synchronous flags.
 */
export async function runCliAsync(argv: string[], deps: CliRuntimeDeps = {}): Promise<CliResult> {
  return argv[0] === "check" ? runCheck(argv.slice(1), deps) : runCli(argv);
}

/**
 * Writes a `CliResult` to the correct process streams: reports to stdout (even on failure),
 * errors and diagnostics to stderr, and sets `process.exitCode`.
 */
export function writeCliResult(
  result: CliResult,
  stdout: NodeJS.WritableStream = process.stdout,
  stderr: NodeJS.WritableStream = process.stderr,
): void {
  const stream = result.stream ?? (result.exitCode === 0 ? "stdout" : "stderr");
  if (result.output) {
    // Reports on stdout are already sanitized by their formatters (and JSON must stay byte-exact);
    // error text on stderr may quote a hostile page, so it is cleaned line by line.
    (stream === "stdout" ? stdout : stderr).write(
      stream === "stdout" ? result.output : sanitizeErrorText(result.output),
    );
  }
  if (result.diagnostics) {
    stderr.write(sanitizeErrorText(result.diagnostics));
  }
  if (result.exitCode !== 0) {
    process.exitCode = result.exitCode;
  }
}
