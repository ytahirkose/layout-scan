import type { LayoutReport } from "../types";

export interface ViewportSpec {
  /** `'mobile'` (375x812), `'desktop'` (1280x800), or a custom `'<width>x<height>'` label. */
  name: "mobile" | "desktop" | `${number}x${number}`;
  width: number;
  height: number;
}

export interface AuditUrlOptions {
  url: string;
  viewports?: ViewportSpec[];
  maxCls?: number;
  waitForClsMs?: number;
  overflowTolerance?: number;
  minZIndexThreshold?: number;
  maxDepth?: number;
  screenshotPath?: string;
  /** Opt in to failing on WCAG touch-target and color-contrast findings. Defaults to `false`. */
  checkA11y?: boolean;
  /** Extra CSS selectors excluded from every detector (like `data-layout-scan-ignore`). */
  ignoreSelectors?: string[];
  /**
   * Audit the page even when the main document answers with an HTTP error status (>= 400).
   * Defaults to `false` since `1.6.0`: error pages (404/500) fail the audit instead of being
   * audited as if they were the app.
   */
  allowHttpErrors?: boolean;
  /**
   * Host allowlist (since `1.6.0`): `host` or `host:port` entries (no wildcards; invalid entries
   * throw). When non-empty, the browser is launched with all traffic routed through a loopback
   * proxy that refuses other hosts — every frame (including cross-site iframes), dedicated/shared/
   * service workers, `fetch`, WebSockets and redirect hops — and page requests are additionally
   * checked via CDP `Fetch` (`data:`, `blob:`, `about:` allowed; `file:` only with
   * `allowFileUrls`). Used by `layout-scan mcp --allowed-hosts`.
   */
  allowedHosts?: string[];
  /** With `allowedHosts`: also allow `file:` requests. Defaults to `false`. */
  allowFileUrls?: boolean;
  /**
   * Return the annotated PNG screenshot bytes in `AuditUrlResult.screenshot` (first failing
   * viewport, else the first viewport). Defaults to `false`.
   */
  captureScreenshot?: boolean;
}

export interface AuditUrlResult {
  url: string;
  passed: boolean;
  maxCls: number;
  reports: LayoutReport[];
  /**
   * Non-fatal problems with the audit itself (since `1.6.0`), e.g. a mobile viewport whose page
   * has no `<meta name="viewport">` and therefore lays out at 980px.
   */
  warnings?: string[];
  /** Annotated PNG screenshot, only when `captureScreenshot: true` was requested. */
  screenshot?: Uint8Array;
}

export interface CliResult {
  exitCode: number;
  output: string;
  /**
   * Stream `output` belongs on. Reports (agent/json/pr-comment/sarif) always go to `stdout`
   * — even when the audit fails — so `--format sarif > results.sarif` works; usage and runtime
   * errors go to `stderr`. When omitted: `stdout` for exit code 0, `stderr` otherwise.
   */
  stream?: "stdout" | "stderr";
  /** Optional diagnostic line(s) for `stderr` printed in addition to `output`. */
  diagnostics?: string;
}

export interface CliRuntimeDeps {
  auditUrl?: (options: AuditUrlOptions) => Promise<AuditUrlResult>;
}
