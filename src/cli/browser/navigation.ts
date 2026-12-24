import type { ViewportSpec } from "../types";

export interface NavigationPolicy {
  allowHttpErrors: boolean;
  allowedHosts: string[];
  allowFileUrls: boolean;
  captureScreenshot: boolean;
  /** Extra Chromium switches (the egress proxy, when an allowlist is active). */
  browserArgs: string[];
  /** Records a viewport that was audited while its page still had network requests. */
  onNetworkBusy: (viewport: ViewportSpec) => void;
  /** Records a request refused by the page-level CDP Fetch guard. */
  onBlocked: (url: string) => void;
}

/**
 * Throws when the main document answered with an HTTP error (>= 400), unless `allowHttpErrors`.
 * `undefined`/`0` statuses (file://, cached or non-HTTP navigations) are accepted.
 */
export function assertNavigationOk(
  url: string,
  status: number | undefined,
  allowHttpErrors = false,
): void {
  if (allowHttpErrors || typeof status !== "number" || !Number.isFinite(status)) return;
  if (status >= 400) {
    throw new Error(
      `Navigation to ${url} returned HTTP ${status}; refusing to audit an error page. Pass --allow-http-errors (MCP: allowHttpErrors: true) to audit it anyway.`,
    );
  }
}
