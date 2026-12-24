import type { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";

/** `rmSync` options for temporary profiles: retries cover files still locked (Windows) or busy. */
export const RM_PROFILE_OPTIONS = {
  recursive: true,
  force: true,
  maxRetries: 5,
  retryDelay: 100,
} as const;

/**
 * Browsers launched for an audit (CDP fallback or Playwright) that are still running. If the
 * process is interrupted (SIGINT/SIGTERM/SIGHUP, e.g. Ctrl+C or an MCP client stopping the
 * server) or exits while an audit runs, they are stopped and their temporary profiles removed,
 * instead of leaving an orphaned headless browser (with an open DevTools port on the CDP path).
 */
export interface LiveBrowser {
  /** Graceful, bounded stop; idempotent. */
  stop: () => Promise<void>;
  /** Last resort on `process.exit` (synchronous). */
  killSync: () => void;
}

const liveBrowsers = new Set<LiveBrowser>();

const CLEANUP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export function registerLiveBrowser(browser: LiveBrowser): void {
  liveBrowsers.add(browser);
  installBrowserCleanup();
}

/** Stops a registered browser and forgets it. */
export async function releaseLiveBrowser(browser: LiveBrowser): Promise<void> {
  try {
    await browser.stop();
  } finally {
    liveBrowsers.delete(browser);
    if (liveBrowsers.size === 0) uninstallBrowserCleanup();
  }
}

/** Stops every running audit browser (signals, a vanished MCP client). */
export function stopAllLiveBrowsers(): Promise<void> {
  return Promise.all(
    [...liveBrowsers].map((b) => releaseLiveBrowser(b).catch(() => undefined)),
  ).then(() => undefined);
}

function killLiveBrowsersSync(): void {
  for (const browser of liveBrowsers) {
    try {
      browser.killSync();
    } catch {
      // ignore
    }
  }
  liveBrowsers.clear();
}

/**
 * A spawned Chrome: SIGTERM, SIGKILL after 1 s (then a bounded wait for the kill to land), and
 * only then removes the profile, so helper processes cannot recreate files in it.
 */
export function cdpLiveBrowser(child: ReturnType<typeof spawn>, userDataDir: string): LiveBrowser {
  return {
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise<void>((resolve) => {
          let giveUp: ReturnType<typeof setTimeout> | undefined;
          const killTimer = setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
            giveUp = setTimeout(resolve, 2_000);
          }, 1_000);
          child.once("exit", () => {
            clearTimeout(killTimer);
            if (giveUp) clearTimeout(giveUp);
            resolve();
          });
        });
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        await exited;
      }
      // Helpers that can outlive Chrome (crashpad, an updater) inherit this pipe: without this the
      // CLI prints its result but does not exit until they do.
      child.stderr?.destroy();
      try {
        fs.rmSync(userDataDir, RM_PROFILE_OPTIONS);
      } catch {
        // ignore
      }
    },
    killSync: () => {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      } catch {
        // ignore
      }
      try {
        fs.rmSync(userDataDir, RM_PROFILE_OPTIONS);
      } catch {
        // ignore
      }
    },
  };
}

/**
 * Set while a signal stops the running browsers, and kept set when the process then terminates:
 * audits that start meanwhile (queued MCP calls) are refused instead of launching a new browser.
 */
let stoppingOnSignal = false;

/** Whether a signal is stopping the process (see {@link stoppingOnSignal}). */
export function isStopping(): boolean {
  return stoppingOnSignal;
}

/** Throws when a signal is stopping the process (see {@link stoppingOnSignal}). */
export function assertNotStopping(): void {
  if (stoppingOnSignal) throw new Error("layout-scan is shutting down (interrupted by a signal).");
}

function onCleanupSignal(signal: NodeJS.Signals): void {
  if (stoppingOnSignal) return;
  stoppingOnSignal = true;
  void stopAllLiveBrowsers().finally(() => {
    uninstallBrowserCleanup();
    // Without other listeners, keep Node's default behaviour for the signal: terminate.
    if (process.listenerCount(signal) === 0) {
      try {
        process.kill(process.pid, signal);
      } catch {
        process.exit(128 + (os.constants.signals[signal] ?? 1));
      }
      return;
    }
    // A host process handles the signal itself and keeps running: allow later audits.
    stoppingOnSignal = false;
  });
}

let cleanupInstalled = false;

function installBrowserCleanup(): void {
  if (cleanupInstalled) return;
  cleanupInstalled = true;
  for (const signal of CLEANUP_SIGNALS) process.on(signal, onCleanupSignal);
  process.on("exit", killLiveBrowsersSync);
}

function uninstallBrowserCleanup(): void {
  if (!cleanupInstalled) return;
  cleanupInstalled = false;
  for (const signal of CLEANUP_SIGNALS) process.off(signal, onCleanupSignal);
  process.off("exit", killLiveBrowsersSync);
}
