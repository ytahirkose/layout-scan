import {
  type EgressProxy,
  egressProxyBrowserArgs,
  startEgressProxy,
} from "../../core/egress-proxy";
import {
  createRequestGuard,
  normalizeHostList,
  parseAllowedHosts,
} from "../../core/host-allowlist";
import { DEFAULT_PAGE_AUDIT_MAX_DEPTH, type PageAuditInput } from "../../core/page-audit";
import { redactCredentialsInText, redactUrlCredentials } from "../../core/text-safety";
import type { LayoutReport } from "../../types";
import { NETWORK_IDLE_TIMEOUT_MS } from "../deadline";
import type { AuditUrlOptions, AuditUrlResult, ViewportSpec } from "../types";
import { normalizeCheckUrl } from "../url";
import { DESKTOP_VIEWPORT, MOBILE_EMULATION_MAX_WIDTH, MOBILE_VIEWPORT } from "../viewports";
import { blockedRequestLabel, formatBlockedWarning, isBrowserServiceLabel } from "./allowlist";
import type { NavigationPolicy } from "./navigation";
import { auditViaNodeCdp } from "./node-cdp";
import { auditViaPlaywright } from "./playwright";
import { type AuditRun, doesReportFail } from "./run";

/** Detects pages that ignored the requested mobile width (no `<meta name="viewport">`). */
function collectAuditWarnings(
  viewports: readonly ViewportSpec[],
  reports: readonly LayoutReport[],
): string[] {
  const warnings: string[] = [];
  reports.forEach((report, i) => {
    const requested = viewports[i];
    if (!requested || requested.width >= MOBILE_EMULATION_MAX_WIDTH) return;
    if (report.viewport.width > requested.width + 1) {
      warnings.push(
        `${requested.width}x${requested.height}: the page laid out at ${report.viewport.width}px instead of ${requested.width}px — it has no <meta name="viewport" content="width=device-width, initial-scale=1">, so phones render a zoomed-out desktop layout. Add the meta tag; overflow findings for this viewport are measured against ${report.viewport.width}px.`,
      );
    }
  });
  return warnings;
}

/**
 * Audits a URL using user-installed `playwright` / `playwright-core` if available,
 * falling back cleanly to zero-dependency local Chrome/Chromium/Edge headless via Node CDP.
 */
export async function auditUrlWithBrowser(options: AuditUrlOptions): Promise<AuditUrlResult> {
  try {
    return await runAudit(options);
  } catch (error) {
    // Our own messages and Playwright's call log quote the full URL, basic-auth password included.
    if (error instanceof Error) {
      error.message = redactCredentialsInText(error.message);
      if (typeof error.stack === "string") error.stack = redactCredentialsInText(error.stack);
    }
    throw error;
  }
}

async function runAudit(options: AuditUrlOptions): Promise<AuditUrlResult> {
  const url = normalizeCheckUrl(options.url);
  const viewports =
    options.viewports && options.viewports.length > 0
      ? options.viewports
      : [MOBILE_VIEWPORT, DESKTOP_VIEWPORT];
  const maxCls = options.maxCls ?? 0.1;
  const checkA11y = options.checkA11y === true;
  const screenshotPath = options.screenshotPath;
  const auditInput: PageAuditInput = {
    overflowTolerance: options.overflowTolerance ?? 1,
    minZIndexThreshold: options.minZIndexThreshold ?? 50,
    maxDepth: options.maxDepth ?? DEFAULT_PAGE_AUDIT_MAX_DEPTH,
    waitForClsMs: options.waitForClsMs ?? 250,
    ...(options.ignoreSelectors && options.ignoreSelectors.length > 0
      ? { ignoreSelectors: [...options.ignoreSelectors] }
      : {}),
  };

  let pageBlockedTotal = 0;
  const pageBlocked: string[] = [];
  const busyViewports = new Set<string>();
  const nav: NavigationPolicy = {
    allowHttpErrors: options.allowHttpErrors === true,
    allowedHosts: normalizeHostList(options.allowedHosts ?? []),
    allowFileUrls: options.allowFileUrls === true,
    captureScreenshot: options.captureScreenshot === true,
    browserArgs: [],
    onNetworkBusy: (vp) => busyViewports.add(`${vp.width}x${vp.height}`),
    onBlocked: (blockedUrl: string) => {
      pageBlockedTotal++;
      if (pageBlocked.length < 200) pageBlocked.push(blockedRequestLabel(blockedUrl));
    },
  };
  if (
    nav.allowedHosts.length > 0 &&
    !createRequestGuard(nav.allowedHosts, nav.allowFileUrls)(url)
  ) {
    throw new Error(
      `Navigation to ${url} is blocked by the host allowlist (${nav.allowedHosts.join(", ")}).`,
    );
  }

  // With an allowlist, all browser traffic (every frame, worker and service worker, fetch and
  // WebSocket) goes through a loopback proxy that refuses other hosts.
  let proxy: EgressProxy | null = null;
  if (nav.allowedHosts.length > 0) {
    proxy = await startEgressProxy(parseAllowedHosts(nav.allowedHosts));
    nav.browserArgs = egressProxyBrowserArgs(proxy.url);
  }
  try {
    const result = await runWithBrowser({
      url,
      viewports,
      auditInput,
      maxCls,
      checkA11y,
      screenshotPath,
      nav,
    });
    const proxyBlocked = proxy?.blocked ?? [];
    const fromPage = proxyBlocked.filter((label) => !isBrowserServiceLabel(label));
    const blockedWarning = formatBlockedWarning(
      pageBlockedTotal + (proxy?.blockedCount() ?? 0) - (proxyBlocked.length - fromPage.length),
      [...pageBlocked, ...fromPage],
    );
    const warnings = [
      ...(result.warnings ?? []),
      ...(busyViewports.size > 0
        ? [
            `${[...busyViewports].join(", ")}: the page still had network requests ${NETWORK_IDLE_TIMEOUT_MS / 1000} s after it loaded (polling, streaming or a slow response). It was audited as it was then; if it renders later, raise --wait-cls (waitForClsMs).`,
          ]
        : []),
      ...(blockedWarning ? [blockedWarning] : []),
    ];
    return warnings.length > 0 ? { ...result, warnings } : result;
  } finally {
    await proxy?.close();
  }
}

async function runWithBrowser(run: AuditRun): Promise<AuditUrlResult> {
  const { reports, screenshot } = (await auditViaPlaywright(run)) ?? (await auditViaNodeCdp(run));

  const warnings = collectAuditWarnings(run.viewports, reports);
  const passed = !reports.some((report) => doesReportFail(report, run.maxCls, run.checkA11y));
  return {
    url: redactUrlCredentials(run.url),
    passed,
    maxCls: run.maxCls,
    reports,
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(run.nav.captureScreenshot && screenshot ? { screenshot } : {}),
  };
}
