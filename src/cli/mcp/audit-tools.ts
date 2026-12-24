import { formatForAgent } from "../../core/agent-format";
import { formatAgentSnapshot } from "../../core/agent-snapshot";
import { toSingleLine } from "../../core/text-safety";
import { checkSelectorSyntax } from "../args";
import { auditUrlWithBrowser } from "../browser/audit";
import { AGENT_PROMPT_TEXT, buildCiSnippet, SNIPPET_TEXT } from "../help";
import { capText, firstLine } from "../text";
import type { AuditUrlResult, ViewportSpec } from "../types";
import { normalizeCheckUrl } from "../url";
import { DESKTOP_VIEWPORT, MOBILE_VIEWPORT, parseViewportSpec } from "../viewports";
import { checkMcpFinalUrls, checkMcpUrlPolicy, resolveMcpPolicy } from "./policy";
import { buildMcpScreenshotContent, buildMcpStructuredResult } from "./results";
import type { McpServerDeps } from "./types";

/** Default findings per category listed by the MCP `audit_url` tool. */
const MCP_DEFAULT_MAX_PER_CATEGORY = 25;
/** Hard cap on MCP tool text so one call cannot flood an agent's context window. */
const MCP_MAX_TEXT_CHARS = 60_000;
/** Upper bound for MCP-supplied `waitForClsMs`, so one tool call cannot hang the server. */
const MAX_MCP_WAIT_FOR_CLS_MS = 30_000;

type ToolArgs = Record<string, unknown>;

/** The `result` of a `tools/call` response. */
export interface ToolResult {
  isError?: boolean;
  content: Array<Record<string, unknown>>;
  structuredContent?: Record<string, unknown>;
}

function toolError(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

/** Runs one MCP tool. Returns `null` when no tool has that name. */
export async function callMcpTool(
  toolName: string,
  args: ToolArgs,
  deps: McpServerDeps,
): Promise<ToolResult | null> {
  if (toolName === "get_ci_guard") return getCiGuard(args);
  if (toolName === "audit_url" || toolName === "get_layout_snapshot") {
    return auditPage(toolName, args, deps);
  }
  return null;
}

function getCiGuard(args: ToolArgs): ToolResult {
  const mode = typeof args.mode === "string" ? args.mode : "playwright";
  let targetUrl = "http://localhost:3000";
  if (typeof args.targetUrl === "string" && args.targetUrl.trim()) {
    try {
      targetUrl = normalizeCheckUrl(args.targetUrl);
    } catch (error) {
      return toolError(
        `get_ci_guard rejected: ${firstLine(error instanceof Error ? error.message : String(error))}`,
      );
    }
  }
  const text =
    mode === "snippet"
      ? SNIPPET_TEXT
      : mode === "agent-prompt"
        ? AGENT_PROMPT_TEXT
        : buildCiSnippet(targetUrl, readMaxCls(args));

  return { content: [{ type: "text", text }] };
}

function readMaxCls(args: ToolArgs): number {
  return typeof args.maxCls === "number" && Number.isFinite(args.maxCls) && args.maxCls >= 0
    ? args.maxCls
    : 0.1;
}

function readMaxPerCategory(args: ToolArgs, fallback: number): number {
  return typeof args.maxPerCategory === "number" &&
    Number.isFinite(args.maxPerCategory) &&
    args.maxPerCategory >= 1
    ? Math.floor(args.maxPerCategory)
    : fallback;
}

interface AuditArgs {
  url: string;
  viewports: ViewportSpec[];
  ignoreSelectors: string[];
}

/** Validates the arguments `audit_url` and `get_layout_snapshot` share; returns an error text if invalid. */
function parseAuditArgs(toolName: string, args: ToolArgs, deps: McpServerDeps): AuditArgs | string {
  const url = typeof args.url === "string" ? args.url.trim() : "";
  if (!url) return "Missing required argument: url";

  const urlPolicyError = checkMcpUrlPolicy(url, deps);
  if (urlPolicyError) return `${toolName} rejected: ${toSingleLine(urlPolicyError)}`;

  const viewportPreset =
    typeof args.viewport === "string" ? args.viewport.trim().toLowerCase() : "both";
  let viewports: ViewportSpec[];
  if (viewportPreset === "both" || viewportPreset === "") {
    viewports = [MOBILE_VIEWPORT, DESKTOP_VIEWPORT];
  } else {
    const spec = parseViewportSpec(viewportPreset);
    if (!spec) {
      return `${toolName} rejected: invalid viewport "${String(args.viewport)}". Use mobile, desktop, both, or WIDTHxHEIGHT (100-10000px), e.g. 390x844.`;
    }
    viewports = [spec];
  }

  const ignoreSelectors = Array.isArray(args.ignore)
    ? args.ignore
        .filter((sel): sel is string => typeof sel === "string" && sel.trim().length > 0)
        .map((sel) => sel.trim())
        .slice(0, 50)
    : [];
  const invalidSelector = ignoreSelectors
    .map((sel) => ({ sel, error: checkSelectorSyntax(sel) }))
    .find((entry) => entry.error);
  if (invalidSelector) {
    return `${toolName} rejected: invalid ignore selector ${JSON.stringify(invalidSelector.sel)} (${invalidSelector.error}).`;
  }

  return { url, viewports, ignoreSelectors };
}

async function auditPage(
  toolName: "audit_url" | "get_layout_snapshot",
  args: ToolArgs,
  deps: McpServerDeps,
): Promise<ToolResult> {
  const parsed = parseAuditArgs(toolName, args, deps);
  if (typeof parsed === "string") return toolError(parsed);
  const { url, viewports, ignoreSelectors } = parsed;

  const waitForClsMs =
    typeof args.waitForClsMs === "number" &&
    Number.isFinite(args.waitForClsMs) &&
    args.waitForClsMs >= 0
      ? Math.min(args.waitForClsMs, MAX_MCP_WAIT_FOR_CLS_MS)
      : 250;
  const checkA11y = args.checkA11y === true;

  try {
    const auditor = deps.auditUrl ?? auditUrlWithBrowser;
    const policy = resolveMcpPolicy(deps);
    const wantScreenshot = toolName === "audit_url" && args.screenshot === true;
    const result = await auditor({
      url,
      viewports,
      maxCls: readMaxCls(args),
      waitForClsMs,
      ...(checkA11y ? { checkA11y: true } : {}),
      ...(ignoreSelectors.length > 0 ? { ignoreSelectors } : {}),
      ...(args.allowHttpErrors === true ? { allowHttpErrors: true } : {}),
      ...(policy.allowedHosts.length > 0
        ? { allowedHosts: policy.allowedHosts, allowFileUrls: policy.allowFileUrls }
        : {}),
      ...(wantScreenshot ? { captureScreenshot: true } : {}),
    });

    const finalUrlError = checkMcpFinalUrls(result.reports, deps);
    if (finalUrlError) return toolError(`${toolName} rejected: ${toSingleLine(finalUrlError)}`);

    if (toolName === "get_layout_snapshot") return renderSnapshotResult(result, args, checkA11y);
    const rendered = renderAuditResult(result, args, checkA11y);
    if (wantScreenshot) {
      rendered.content.push(buildMcpScreenshotContent(result.screenshot, viewports));
    }
    return rendered;
  } catch (error) {
    const msg = firstLine(error instanceof Error ? error.message : String(error));
    return toolError(`${toolName} failed: ${msg}`);
  }
}

function renderSnapshotResult(
  result: AuditUrlResult,
  args: ToolArgs,
  checkA11y: boolean,
): ToolResult {
  const format = args.format === "json" ? "json" : "text";
  const maxPerCategory = readMaxPerCategory(args, 5);
  const includeRects = args.includeRects === true;
  const render = (limit: number): string[] =>
    result.reports.map((r) =>
      formatAgentSnapshot(r, { format, maxPerCategory: limit, includeRects }),
    );
  const renderJson = (limit: number): string => {
    const items = render(limit);
    return items.length === 1
      ? (items[0] ?? "{}")
      : JSON.stringify({
          url: result.url,
          passed: result.passed,
          maxCls: result.maxCls,
          snapshots: items.map((s) => JSON.parse(s) as unknown),
        });
  };

  let text: string;
  if (format === "json") {
    // JSON cannot be cut like text: list fewer findings until it fits the cap.
    let limit = Math.min(maxPerCategory, MCP_MAX_TEXT_CHARS);
    text = renderJson(limit);
    while (text.length > MCP_MAX_TEXT_CHARS && limit > 1) {
      limit = Math.floor(limit / 2);
      text = renderJson(limit);
    }
    if (text.length > MCP_MAX_TEXT_CHARS) {
      throw new Error(
        'the JSON snapshot exceeds the output cap; use format "text" or fewer viewports.',
      );
    }
  } else {
    text = `${capText(render(maxPerCategory).join("\n\n"), MCP_MAX_TEXT_CHARS)}\n\nstatus: ${result.passed ? "PASS" : "FAIL"} (maxCls=${result.maxCls})`;
    if (result.warnings?.length) {
      text += `\n\nwarnings:\n${result.warnings.map((w) => `- ${w}`).join("\n")}`;
    }
  }

  return {
    isError: false,
    content: [{ type: "text", text }],
    structuredContent: buildMcpStructuredResult(result, checkA11y),
  };
}

function renderAuditResult(result: AuditUrlResult, args: ToolArgs, checkA11y: boolean): ToolResult {
  const maxPerCategory = readMaxPerCategory(args, MCP_DEFAULT_MAX_PER_CATEGORY);
  const summary = capText(
    result.reports.map((r) => formatForAgent(r, { maxPerCategory })).join("\n\n"),
    MCP_MAX_TEXT_CHARS,
  );
  const warningsText = result.warnings?.length
    ? `\n\n## WARNINGS\n${result.warnings.map((w) => `- ${w}`).join("\n")}`
    : "";
  return {
    isError: false,
    structuredContent: buildMcpStructuredResult(result, checkA11y),
    content: [
      {
        type: "text",
        text: `${summary}${warningsText}\n\nStatus: ${result.passed ? "PASS" : "FAIL"} (maxCls=${result.maxCls})`,
      },
    ],
  };
}
