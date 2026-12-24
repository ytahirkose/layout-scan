import type { ClsIssue, LayoutReport } from "../../types";
import { formatClsEntry, type RawLayoutShiftEntry } from "./cls";
import { isBrowser } from "./dom";
import { compileIgnoreSelectors, withIgnoreSelectors } from "./ignore";
import { scanLayoutSync } from "./scan";
import { createScanContext } from "./scan-context";

export interface PageAuditInput {
  overflowTolerance: number;
  minZIndexThreshold: number;
  maxDepth: number;
  waitForClsMs: number;
  checkTouchTargets?: boolean;
  checkContrast?: boolean;
  minTouchTargetPx?: number;
  /** Extra CSS selectors whose matching elements (and subtrees) are skipped, like `data-layout-scan-ignore`. */
  ignoreSelectors?: string[];
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = setTimeout(finish, 60);
      requestAnimationFrame(() => {
        clearTimeout(timer);
        finish();
      });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * Collects real Chromium CLS entries via `PerformanceObserver({ type: 'layout-shift', buffered: true })`
 * across optional `waitForClsMs` + double `requestAnimationFrame`, falling back to
 * `performance.getEntriesByType('layout-shift')` only when `PerformanceObserver` is unavailable.
 */
export async function auditPageInBrowser(input: PageAuditInput): Promise<LayoutReport> {
  if (!isBrowser()) {
    return scanLayoutSync({}, [], false);
  }
  // Fail fast on invalid ignore selectors before waiting for CLS.
  compileIgnoreSelectors(input.ignoreSelectors);

  const collectedRaw: RawLayoutShiftEntry[] = [];
  const seenEntries = new Set<object>();
  let observer: PerformanceObserver | null = null;
  let usedObserver = false;

  const pushEntry = (raw: RawLayoutShiftEntry) => {
    if (raw && typeof raw === "object" && !seenEntries.has(raw)) {
      seenEntries.add(raw);
      collectedRaw.push(raw);
    }
  };

  const canObserveLayoutShift =
    typeof PerformanceObserver !== "undefined" &&
    (!Array.isArray(PerformanceObserver.supportedEntryTypes) ||
      PerformanceObserver.supportedEntryTypes.includes("layout-shift"));

  if (canObserveLayoutShift) {
    try {
      observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          pushEntry(entry as RawLayoutShiftEntry);
        }
      });
      observer.observe({ type: "layout-shift", buffered: true });
      usedObserver = true;
    } catch {
      observer = null;
      usedObserver = false;
    }
  }

  try {
    const waitMs =
      typeof input.waitForClsMs === "number" &&
      Number.isFinite(input.waitForClsMs) &&
      input.waitForClsMs > 0
        ? input.waitForClsMs
        : 0;
    if (waitMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    }
    await nextFrame();
    await nextFrame();

    if (observer && typeof observer.takeRecords === "function") {
      try {
        for (const entry of observer.takeRecords()) {
          pushEntry(entry as RawLayoutShiftEntry);
        }
      } catch {
        // Ignore takeRecords errors
      }
    }
  } finally {
    if (observer) {
      try {
        observer.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
  }

  // Only without an observer: Chrome logs a deprecation warning in the audited page's console.
  if (
    !usedObserver &&
    typeof performance !== "undefined" &&
    typeof performance.getEntriesByType === "function"
  ) {
    try {
      const legacyEntries = performance.getEntriesByType("layout-shift") as RawLayoutShiftEntry[];
      for (const entry of legacyEntries) {
        pushEntry(entry);
      }
    } catch {
      // Ignore
    }
  }

  const clsCtx = createScanContext();
  const clsIssues: ClsIssue[] = [];
  withIgnoreSelectors(input.ignoreSelectors, () => {
    for (const entry of collectedRaw) {
      const formatted = formatClsEntry(entry, clsCtx, false);
      if (formatted) clsIssues.push(formatted);
    }
  });

  return scanLayoutSync(
    {
      overflowTolerance: input.overflowTolerance,
      minZIndexThreshold: input.minZIndexThreshold,
      maxDepth: input.maxDepth,
      checkTouchTargets: input.checkTouchTargets,
      checkContrast: input.checkContrast,
      minTouchTargetPx: input.minTouchTargetPx,
      ...(Array.isArray(input.ignoreSelectors) ? { ignoreSelectors: input.ignoreSelectors } : {}),
    },
    clsIssues,
    false,
  );
}
