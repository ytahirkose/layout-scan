import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequestGuard } from "../../core/host-allowlist";
import { getBrowserAuditExpression, toTrustedReport } from "../../core/page-audit";
import {
  getInjectAnnotationOverlayExpression,
  getRemoveAnnotationOverlayExpression,
} from "../../core/screenshot-overlay";
import { redactUrlCredentials } from "../../core/text-safety";
import type { LayoutReport } from "../../types";
import {
  auditDeadlineMs,
  NETWORK_IDLE_TIMEOUT_MS,
  PAGE_LOAD_TIMEOUT_MS,
  withDeadline,
} from "../deadline";
import { firstLine } from "../text";
import type { ViewportSpec } from "../types";
import { MOBILE_EMULATION_MAX_WIDTH } from "../viewports";
import { createRequestPausedHandler } from "./allowlist";
import {
  createCdpTarget,
  hasNativeWebSocket,
  missingWebSocketMessage,
  SimpleCdpClient,
} from "./cdp-client";
import {
  assertNotStopping,
  cdpLiveBrowser,
  RM_PROFILE_OPTIONS,
  registerLiveBrowser,
  releaseLiveBrowser,
} from "./cleanup";
import { findBrowserExecutable } from "./executable";
import { buildCdpLaunchArgs, waitForDevToolsPort } from "./launch";
import { assertNavigationOk } from "./navigation";
import type { AuditRun, AuditRunResult } from "./run";
import { createScreenshotKeeper } from "./screenshot";

async function captureCdpAnnotatedScreenshot(
  client: SimpleCdpClient,
  report: LayoutReport,
): Promise<Uint8Array | null> {
  await client.send("Runtime.evaluate", {
    expression: getInjectAnnotationOverlayExpression(report, false),
    returnByValue: true,
  });
  try {
    const shot = await client.send<{ data?: string }>("Page.captureScreenshot", {
      format: "png",
    });
    if (!shot.data) return null;
    return Buffer.from(shot.data, "base64");
  } finally {
    await client
      .send("Runtime.evaluate", {
        expression: getRemoveAnnotationOverlayExpression(),
        returnByValue: true,
      })
      .catch(() => undefined);
  }
}

/**
 * Loads the page in a fresh target at one viewport size and runs the in-page audit. Its event
 * listeners go into `unsubscribers` and stay active for the caller: the host allowlist has to
 * answer paused requests until the target is closed, also while a screenshot is taken.
 */
async function auditViewport(
  client: SimpleCdpClient,
  viewport: ViewportSpec,
  expression: string,
  run: AuditRun,
  unsubscribers: Array<() => void>,
): Promise<LayoutReport> {
  // An audited page must never write files: deny downloads for the whole default browser
  // context (this target and every popup it opens) before anything is loaded.
  await client.send("Browser.setDownloadBehavior", { behavior: "deny" });
  if (run.nav.allowedHosts.length > 0) {
    const guard = createRequestGuard(run.nav.allowedHosts, run.nav.allowFileUrls);
    unsubscribers.push(
      client.onEvent(
        "Fetch.requestPaused",
        createRequestPausedHandler(
          (method, params) => client.send(method, params),
          guard,
          run.nav.onBlocked,
        ),
      ),
    );
    await client.send("Fetch.enable", {
      patterns: [{ urlPattern: "*", requestStage: "Request" }],
    });
  }
  // Nobody can answer a dialog in a headless browser, and an open one blocks the page. Dismissed
  // like Playwright does; accepting "beforeunload" lets the navigation it interrupts go on.
  unsubscribers.push(
    client.onEvent("Page.javascriptDialogOpening", (params) => {
      const accept = (params as { type?: string }).type === "beforeunload";
      client.send("Page.handleJavaScriptDialog", { accept }).catch(() => undefined);
    }),
  );
  await client.send("Page.enable");
  await client.send("Runtime.enable");
  await client.send("Network.enable");
  await client.send("Emulation.setDeviceMetricsOverride", {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: viewport.width < MOBILE_EMULATION_MAX_WIDTH,
  });
  if (viewport.width < MOBILE_EMULATION_MAX_WIDTH) {
    await client.send("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
  }

  const documentResponses: Array<{ loaderId?: string; status?: number }> = [];
  unsubscribers.push(
    client.onEvent("Network.responseReceived", (params) => {
      const p = params as {
        type?: string;
        loaderId?: string;
        response?: { status?: number };
      };
      if (p?.type === "Document") {
        documentResponses.push({ loaderId: p.loaderId, status: p.response?.status });
      }
    }),
  );

  // Chrome's own signal, the one behind Playwright's `networkidle`. The loader id tells the
  // audited document from the initial blank page and from frames.
  const idleLoaders = new Set<string>();
  let onIdle: () => void = () => undefined;
  unsubscribers.push(
    client.onEvent("Page.lifecycleEvent", (params) => {
      const event = params as { name?: string; loaderId?: string };
      if (event?.name !== "networkIdle" || !event.loaderId) return;
      idleLoaders.add(event.loaderId);
      onIdle();
    }),
  );
  await client.send("Page.setLifecycleEventsEnabled", { enabled: true });

  const loaded = client.waitForEvent("Page.loadEventFired", PAGE_LOAD_TIMEOUT_MS);
  const navResult = await client.send<{ errorText?: string; loaderId?: string }>("Page.navigate", {
    url: run.url,
  });
  if (navResult?.errorText) {
    // e.g. net::ERR_CONNECTION_REFUSED — never audit Chrome's error page as if it were the app.
    throw new Error(`Navigation to ${run.url} failed: ${navResult.errorText}`);
  }
  const didLoad = await loaded;
  const mainResponse =
    documentResponses.find((r) => navResult?.loaderId && r.loaderId === navResult.loaderId) ??
    documentResponses[0];
  assertNavigationOk(run.url, mainResponse?.status, run.nav.allowHttpErrors);
  if (!didLoad) {
    // Like Playwright's `page.goto`: a half-parsed page would pass with "0 issues".
    throw new Error(
      `${run.url} did not finish loading within ${PAGE_LOAD_TIMEOUT_MS / 1000} s (a script, stylesheet or image that never answers).`,
    );
  }
  const loaderId = navResult?.loaderId;
  if (loaderId) {
    const idle = new Promise<void>((resolve) => {
      onIdle = () => {
        if (idleLoaders.has(loaderId)) resolve();
      };
      onIdle();
    });
    await withDeadline(idle, NETWORK_IDLE_TIMEOUT_MS, "waiting for the network").catch(() => {
      run.nav.onNetworkBusy(viewport);
    });
  }

  const evalRes = await client.send<{
    result?: { value?: LayoutReport; description?: string };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  }>(
    "Runtime.evaluate",
    {
      expression,
      awaitPromise: true,
      returnByValue: true,
    },
    // The in-page audit waits `waitForClsMs` before scanning: never time out before that.
    auditDeadlineMs(run.auditInput),
  );

  if (evalRes.exceptionDetails) {
    throw new Error(
      firstLine(
        evalRes.exceptionDetails.exception?.description ||
          evalRes.exceptionDetails.text ||
          "Failed evaluating layout audit in browser.",
      ),
    );
  }

  if (!evalRes.result?.value) {
    throw new Error("Browser evaluation returned an empty layout report.");
  }

  // The page controls its JS world (it can replace `CSS.escape`): check the shape and sanitize every string.
  const report = toTrustedReport(evalRes.result.value);
  if (!report.url || report.url === "about:blank") {
    report.url = redactUrlCredentials(run.url);
  }
  return report;
}

/** Audits with a locally installed Chrome/Chromium/Edge over CDP, without any dependency. */
export async function auditViaNodeCdp(run: AuditRun): Promise<AuditRunResult> {
  if (!hasNativeWebSocket()) {
    throw new Error(missingWebSocketMessage());
  }

  const browserBin = findBrowserExecutable();
  if (!browserBin) {
    throw new Error(
      "No headless browser found. Install Playwright (`npm i -D playwright && npx playwright install chromium`) or Chrome/Chromium/Edge, or set `CHROME_PATH`.",
    );
  }

  assertNotStopping();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "layout-scan-cdp-"));
  const args = buildCdpLaunchArgs(userDataDir, run.nav.browserArgs);

  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(browserBin, args, {
      stdio: ["ignore", "ignore", "pipe"],
    });
  } catch (error) {
    fs.rmSync(userDataDir, RM_PROFILE_OPTIONS);
    throw error;
  }
  const live = cdpLiveBrowser(child, userDataDir);
  registerLiveBrowser(live);

  try {
    const stderr = child.stderr;
    if (!stderr) throw new Error("Headless browser started without a stderr pipe.");
    const cdpPort = await waitForDevToolsPort(child, stderr, browserBin);

    const reports: LayoutReport[] = [];
    const expression = getBrowserAuditExpression(run.auditInput);
    const screenshots = createScreenshotKeeper(run);

    for (const viewport of run.viewports) {
      const target = await createCdpTarget(cdpPort);
      const client = await SimpleCdpClient.connect(target.webSocketDebuggerUrl);
      const unsubscribers: Array<() => void> = [];
      try {
        const report = await auditViewport(client, viewport, expression, run, unsubscribers);
        reports.push(report);
        await screenshots.offer(report, () => captureCdpAnnotatedScreenshot(client, report));
      } finally {
        for (const off of unsubscribers) off();
        client.close();
        await fetch(`http://127.0.0.1:${cdpPort}/json/close/${target.id}`, {
          signal: AbortSignal.timeout(5_000),
        }).catch(() => undefined);
      }
    }

    return { reports, screenshot: screenshots.finish() };
  } finally {
    await releaseLiveBrowser(live);
  }
}
