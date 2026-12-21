import { layoutEngine } from '../core/engine';
import type { ClsIssue } from '../types';

interface LayoutShiftEntryLike extends PerformanceEntry {
  value?: number;
  hadRecentInput?: boolean;
  sources?: Array<{
    node?: Node | null;
    previousRect?: DOMRectReadOnly;
    currentRect?: DOMRectReadOnly;
  }>;
}

/**
 * Computes the Core Web Vitals max session window CLS score (1s max gap, 5s max window).
 */
export function computeClsScore(
  entries: ReadonlyArray<{ value: number; startTime: number }>,
): number {
  return layoutEngine.computeClsScore(entries);
}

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
  if (!layoutEngine.isBrowser() || typeof PerformanceObserver === 'undefined') {
    return () => {};
  }

  // Fail fast (synchronously) on invalid selectors instead of inside the observer callback.
  layoutEngine.compileIgnoreSelectors(options.ignoreSelectors);
  const ignoreSelectors = Array.isArray(options.ignoreSelectors)
    ? [...options.ignoreSelectors]
    : undefined;

  const supported = PerformanceObserver.supportedEntryTypes;
  if (Array.isArray(supported) && !supported.includes('layout-shift')) {
    return () => {};
  }

  let observer: PerformanceObserver | null = null;

  try {
    observer = new PerformanceObserver((list) => {
      const ctx = layoutEngine.createScanContext();
      const formattedShifts: ClsIssue[] = [];
      layoutEngine.withIgnoreSelectors(ignoreSelectors, () => {
        for (const rawEntry of list.getEntries()) {
          const formatted = layoutEngine.formatClsEntry(
            rawEntry as LayoutShiftEntryLike,
            ctx,
            true,
          );
          if (formatted) formattedShifts.push(formatted);
        }
      });
      for (const shift of formattedShifts) {
        onShift(shift);
      }
    });

    observer.observe({ type: 'layout-shift', buffered: true });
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
