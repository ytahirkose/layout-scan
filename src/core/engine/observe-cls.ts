import type { ClsIssue } from "../../types";
import { formatClsEntry, type RawLayoutShiftEntry } from "./cls";
import { isBrowser } from "./dom";
import { compileIgnoreSelectors, withIgnoreSelectors } from "./ignore";
import { createScanContext } from "./scan-context";

/**
 * Options for `observeLayoutShifts`.
 */
export interface ObserveLayoutShiftsOptions {
  /**
   * CSS selectors whose matching elements (and subtrees) are ignored as shift sources, exactly
   * like `LayoutScanOptions.ignoreSelectors`. A shift whose every source is ignored is dropped.
   * Invalid selectors throw synchronously.
   */
  ignoreSelectors?: string[];
}

/**
 * Attaches a `PerformanceObserver` for `'layout-shift'` entries, ignoring shifts with
 * recent user input (`hadRecentInput: true`) and returning a cleanup disconnect callback.
 */
export function observeLayoutShifts(
  onShift: (issue: ClsIssue) => void,
  options: ObserveLayoutShiftsOptions = {},
): () => void {
  if (!isBrowser() || typeof PerformanceObserver === "undefined") {
    return () => {};
  }

  // Fail fast (synchronously) on invalid selectors instead of inside the observer callback.
  compileIgnoreSelectors(options.ignoreSelectors);
  const ignoreSelectors = Array.isArray(options.ignoreSelectors)
    ? [...options.ignoreSelectors]
    : undefined;

  const supported = PerformanceObserver.supportedEntryTypes;
  if (Array.isArray(supported) && !supported.includes("layout-shift")) {
    return () => {};
  }

  let observer: PerformanceObserver | null = null;

  try {
    observer = new PerformanceObserver((list) => {
      const ctx = createScanContext();
      const formattedShifts: ClsIssue[] = [];
      withIgnoreSelectors(ignoreSelectors, () => {
        for (const rawEntry of list.getEntries()) {
          const formatted = formatClsEntry(rawEntry as RawLayoutShiftEntry, ctx, true);
          if (formatted) formattedShifts.push(formatted);
        }
      });
      for (const shift of formattedShifts) {
        onShift(shift);
      }
    });

    observer.observe({ type: "layout-shift", buffered: true });
  } catch {
    return () => {};
  }

  return () => {
    try {
      observer?.disconnect();
    } catch {
      // Ignore disconnect errors during teardown
    }
  };
}
