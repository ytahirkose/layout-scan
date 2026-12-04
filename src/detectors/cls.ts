import {
  extractReactSource,
  getSelectorPath,
  isBrowser,
  isIgnoredElement,
} from '../core/dom';
import type { ClsIssue, ClsRectSnapshot, ClsSourceInfo } from '../types';

interface LayoutShiftSourceLike {
  node?: Node | null;
  previousRect?: DOMRectReadOnly;
  currentRect?: DOMRectReadOnly;
}

interface LayoutShiftEntryLike extends PerformanceEntry {
  value?: number;
  hadRecentInput?: boolean;
  sources?: LayoutShiftSourceLike[];
}

function toRectSnapshot(rect?: DOMRectReadOnly): ClsRectSnapshot {
  if (!rect) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

/**
 * Attaches a `PerformanceObserver` for `'layout-shift'` entries, ignoring shifts with
 * recent user input (`hadRecentInput: true`) and returning a cleanup disconnect callback.
 */
export function observeLayoutShifts(onShift: (issue: ClsIssue) => void): () => void {
  if (!isBrowser() || typeof PerformanceObserver === 'undefined') {
    return () => {};
  }

  const supported = PerformanceObserver.supportedEntryTypes;
  if (Array.isArray(supported) && !supported.includes('layout-shift')) {
    return () => {};
  }

  let observer: PerformanceObserver | null = null;

  try {
    observer = new PerformanceObserver((list) => {
      for (const rawEntry of list.getEntries()) {
        const entry = rawEntry as LayoutShiftEntryLike;
        if (entry.hadRecentInput) continue;
        const value = typeof entry.value === 'number' ? entry.value : 0;
        if (value <= 0) continue;

        const rawSources = Array.isArray(entry.sources) ? entry.sources : [];
        const sources: ClsSourceInfo[] = [];
        let ignoredCount = 0;

        for (const src of rawSources) {
          const node = src.node;
          if (node instanceof Element && isIgnoredElement(node)) {
            ignoredCount++;
            continue;
          }

          const previousRect = toRectSnapshot(src.previousRect);
          const currentRect = toRectSnapshot(src.currentRect);
          const selector =
            node instanceof Element ? getSelectorPath(node) : 'unknown';
          const reactSource =
            node instanceof Element ? extractReactSource(node) : undefined;

          sources.push({
            selector,
            previousRect,
            currentRect,
            dx: currentRect.x - previousRect.x,
            dy: currentRect.y - previousRect.y,
            ...(reactSource ? { reactSource } : {}),
          });
        }

        if (rawSources.length > 0 && ignoredCount === rawSources.length) {
          continue;
        }

        const primary = sources[0];
        const vectorSummary = primary
          ? ` (${primary.selector} shifted dx=${primary.dx}px, dy=${primary.dy}px)`
          : '';

        onShift({
          type: 'cls',
          value: Number(value.toFixed(4)),
          startTime: Math.round(entry.startTime),
          hadRecentInput: false,
          sources,
          message: `Layout shift score ${value.toFixed(4)}${vectorSummary}.`,
          suggestedFix: primary
            ? `Reserve explicit width/height or min-height above ${primary.selector} (e.g. aspect-ratio or skeleton placeholder) before content/images load.`
            : 'Reserve explicit dimensions on async-loaded media, banners, and fonts to prevent layout shifts.',
        });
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
