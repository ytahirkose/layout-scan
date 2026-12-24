import { countBlockingIssues } from "../../core/verdict";
import type { AuditUrlResult, ViewportSpec } from "../types";

/** Hard caps for the opt-in MCP `screenshot` (images cost roughly width*height/750 tokens). */
const MCP_SCREENSHOT_MAX_PIXELS = 1920 * 1920;

const MCP_SCREENSHOT_MAX_BYTES = 1_500_000;

export function buildMcpScreenshotContent(
  screenshot: Uint8Array | undefined,
  viewports: readonly ViewportSpec[],
): Record<string, unknown> {
  const largest = viewports.reduce((max, vp) => Math.max(max, vp.width * vp.height), 0);
  if (largest > MCP_SCREENSHOT_MAX_PIXELS) {
    return {
      type: "text",
      text: `screenshot omitted: viewport exceeds the ${MCP_SCREENSHOT_MAX_PIXELS}px² cap (use a smaller viewport such as 390x844 or 1280x800).`,
    };
  }
  if (!screenshot || screenshot.byteLength === 0) {
    return { type: "text", text: "screenshot unavailable for this page." };
  }
  if (screenshot.byteLength > MCP_SCREENSHOT_MAX_BYTES) {
    return {
      type: "text",
      text: `screenshot omitted: PNG is ${screenshot.byteLength} bytes (cap ${MCP_SCREENSHOT_MAX_BYTES}).`,
    };
  }
  return {
    type: "image",
    mimeType: "image/png",
    data: Buffer.from(screenshot).toString("base64"),
  };
}

/** Typed MCP result shared by `audit_url` and `get_layout_snapshot` (matches `MCP_RESULT_OUTPUT_SCHEMA`). */
export function buildMcpStructuredResult(
  result: AuditUrlResult,
  checkA11y: boolean,
): Record<string, unknown> {
  const failOn = checkA11y ? { touchTargets: true, contrast: true } : {};
  return {
    url: result.url,
    passed: result.passed,
    maxCls: result.maxCls,
    viewports: result.reports.map((report) => ({
      viewport: `${report.viewport.width}x${report.viewport.height}`,
      pageUrl: report.url,
      clsTotal: report.clsTotal,
      blockingIssues: countBlockingIssues(report, { maxCls: result.maxCls, failOn }),
      counts: {
        total: report.totalIssues,
        overflow: report.overflow.length,
        sticky: report.sticky.length,
        stacking: report.stacking.length,
        cls: report.cls.length,
        touchTargets: report.touchTargets?.length ?? 0,
        contrast: report.contrast?.length ?? 0,
      },
    })),
    warnings: result.warnings ?? [],
  };
}
