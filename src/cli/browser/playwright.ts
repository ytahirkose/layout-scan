import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequestGuard } from "../../core/host-allowlist";
import { captureAnnotatedScreenshot } from "../../playwright";
import type { LayoutReport, PageLike } from "../../types";
import {
  evaluateWithDeadline,
  NETWORK_IDLE_TIMEOUT_MS,
  PAGE_LOAD_TIMEOUT_MS,
  PW_CLOSE_TIMEOUT_MS,
  PW_STEP_TIMEOUT_MS,
  withDeadline,
} from "../deadline";
import type { ViewportSpec } from "../types";
import { MOBILE_EMULATION_MAX_WIDTH } from "../viewports";
import { createRequestPausedHandler } from "./allowlist";
import {
  assertNotStopping,
  isStopping,
  type LiveBrowser,
  registerLiveBrowser,
  releaseLiveBrowser,
} from "./cleanup";
import { isSandboxRequested } from "./launch";
import type { NavigationPolicy } from "./navigation";
import { assertNavigationOk } from "./navigation";
import type { AuditRun, AuditRunResult } from "./run";
import { createScreenshotKeeper, type ScreenshotKeeper } from "./screenshot";

interface PlaywrightCdpSessionLike {
  send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  on: (event: string, listener: (params: unknown) => void) => void;
}

async function installPlaywrightRequestGuard(page: unknown, nav: NavigationPolicy): Promise<void> {
  const context = (page as { context?: () => unknown }).context?.() as
    | { newCDPSession?: (p: unknown) => Promise<PlaywrightCdpSessionLike> }
    | undefined;
  const newCDPSession = context?.newCDPSession;
  if (typeof newCDPSession !== "function") {
    throw new Error(
      "The host allowlist needs a Chromium CDP session, which this Playwright browser does not provide.",
    );
  }
  const session = await newCDPSession.call(context, page);
  const guard = createRequestGuard(nav.allowedHosts, nav.allowFileUrls);
  // Fetch interception covers navigations, every redirect hop, iframes and subresources
  // (Playwright's page.route() does not see redirect hops).
  session.on(
    "Fetch.requestPaused",
    createRequestPausedHandler(
      (method, params) => session.send(method, params),
      guard,
      nav.onBlocked,
    ),
  );
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
}

interface PlaywrightModuleLike {
  chromium?: {
    launch?: (opts?: Record<string, unknown>) => Promise<{
      newPage: (opts?: Record<string, unknown>) => Promise<
        PageLike & {
          goto: (url: string, opts?: Record<string, unknown>) => Promise<unknown>;
          waitForLoadState?: (state: "networkidle", opts?: { timeout?: number }) => Promise<void>;
          setViewportSize?: (size: { width: number; height: number }) => Promise<void>;
          close: () => Promise<void>;
        }
      >;
      close: () => Promise<void>;
    }>;
  };
}

async function tryLoadPlaywright(): Promise<PlaywrightModuleLike | null> {
  for (const pkgName of ["playwright", "playwright-core"]) {
    try {
      const cwdRequire = createRequire(path.join(process.cwd(), "package.json"));
      const resolved = cwdRequire.resolve(pkgName);
      const mod = (await import(pathToFileURL(resolved).href)) as {
        default?: PlaywrightModuleLike;
      } & PlaywrightModuleLike;
      const pw = mod.default ?? mod;
      if (pw?.chromium?.launch) return pw;
    } catch {
      // Fallback to direct module resolution
    }

    try {
      const mod = (await import(pkgName)) as {
        default?: PlaywrightModuleLike;
      } & PlaywrightModuleLike;
      const pw = mod.default ?? mod;
      if (pw?.chromium?.launch) return pw;
    } catch {
      // Try next package
    }
  }
  return null;
}

type LaunchFn = NonNullable<NonNullable<PlaywrightModuleLike["chromium"]>["launch"]>;
type PlaywrightBrowser = Awaited<ReturnType<LaunchFn>>;

/** Launches Playwright's Chromium, or returns `null` when it cannot start. */
async function launchPlaywrightBrowser(
  launch: LaunchFn,
  browserArgs: string[],
): Promise<{ browser: PlaywrightBrowser; live: LiveBrowser } | null> {
  // Registered before the launch, so a signal during it waits (bounded) for the browser and
  // closes it, which also removes Playwright's temporary profile and artifacts directories.
  // A launch that never settles is abandoned after the close limit; Playwright kills such a
  // browser itself when the process exits.
  let launching: ReturnType<LaunchFn> | undefined;
  const live: LiveBrowser = {
    stop: async () => {
      const started = launching
        ? await withDeadline(
            launching,
            PW_CLOSE_TIMEOUT_MS,
            "waiting for the browser launch",
          ).catch(() => null)
        : null;
      if (started) {
        await withDeadline(started.close(), PW_CLOSE_TIMEOUT_MS, "closing the browser").catch(
          () => undefined,
        );
      }
    },
    killSync: () => undefined,
  };
  registerLiveBrowser(live);
  try {
    launching = launch({
      headless: true,
      timeout: PW_STEP_TIMEOUT_MS,
      // layout-scan stops the browser itself on these signals (see registerLiveBrowser) and
      // then terminates; Playwright's own handlers would close it but keep the process alive.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      ...(process.platform === "linux" && isSandboxRequested() ? { chromiumSandbox: true } : {}),
      ...(browserArgs.length > 0 ? { args: browserArgs } : {}),
    });
    const browser = await launching;
    assertNotStopping();
    return { browser, live };
  } catch (error) {
    await releaseLiveBrowser(live);
    if (isStopping()) throw error;
    // Playwright is installed but its browser cannot launch (e.g. `playwright-core` without
    // downloaded browsers): fall back to a locally installed Chrome/Edge via CDP.
    return null;
  }
}

async function auditViewport(
  browser: PlaywrightBrowser,
  viewport: ViewportSpec,
  run: AuditRun,
  screenshots: ScreenshotKeeper,
): Promise<LayoutReport> {
  const isMobile = viewport.width < MOBILE_EMULATION_MAX_WIDTH;
  // Same emulation as the CDP fallback (meta viewport honoured on mobile, touch enabled),
  // so the verdict does not depend on whether Playwright is installed.
  const page = await withDeadline(
    browser.newPage({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 1,
      isMobile,
      hasTouch: isMobile,
      // Downloads are cancelled: an audited page must never write files.
      acceptDownloads: false,
    }),
    PW_STEP_TIMEOUT_MS,
    "opening a page",
  );
  try {
    if (run.nav.allowedHosts.length > 0) {
      await withDeadline(
        installPlaywrightRequestGuard(page, run.nav),
        PW_STEP_TIMEOUT_MS,
        "installing the host allowlist",
      );
    }
    // Navigation / timeout / evaluation errors are real failures: surface them.
    const response = await page.goto(run.url, {
      waitUntil: "load",
      timeout: PAGE_LOAD_TIMEOUT_MS,
    });
    const status =
      response && typeof (response as { status?: unknown }).status === "function"
        ? (response as { status: () => number }).status()
        : undefined;
    assertNavigationOk(run.url, status, run.nav.allowHttpErrors);
    await page
      .waitForLoadState?.("networkidle", { timeout: NETWORK_IDLE_TIMEOUT_MS })
      .catch(() => run.nav.onNetworkBusy(viewport));
    const report = await evaluateWithDeadline(page as PageLike, run.auditInput);

    await screenshots.offer(report, () =>
      withDeadline(
        captureAnnotatedScreenshot(page, report),
        PW_STEP_TIMEOUT_MS,
        "capturing the annotated screenshot (is the page's main thread blocked?)",
      ),
    );
    return report;
  } finally {
    await withDeadline(page.close(), PW_CLOSE_TIMEOUT_MS, "closing the page").catch(
      () => undefined,
    );
  }
}

/**
 * Audits with the user's own `playwright` / `playwright-core`. Returns `null` when none is
 * installed or its browser cannot launch; every later failure is a real one and is thrown.
 */
export async function auditViaPlaywright(run: AuditRun): Promise<AuditRunResult | null> {
  const chromium = (await tryLoadPlaywright())?.chromium;
  assertNotStopping();
  if (!chromium?.launch) return null;

  const launched = await launchPlaywrightBrowser(
    chromium.launch.bind(chromium),
    run.nav.browserArgs,
  );
  if (!launched) return null;
  try {
    const reports: LayoutReport[] = [];
    const screenshots = createScreenshotKeeper(run);
    for (const viewport of run.viewports) {
      reports.push(await auditViewport(launched.browser, viewport, run, screenshots));
    }
    return { reports, screenshot: screenshots.finish() };
  } finally {
    await releaseLiveBrowser(launched.live);
  }
}
