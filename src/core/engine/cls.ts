import type { ClsIssue, ClsRectSnapshot, ClsSourceInfo } from "../../types";
import { attachNonEnumerable, makeElementWeakRef } from "./dom";
import { isIgnoredElement } from "./ignore";
import type { ScanContext } from "./types";

interface RawLayoutShiftSource {
  node?: Node | null;
  previousRect?: DOMRectReadOnly;
  currentRect?: DOMRectReadOnly;
}

export interface RawLayoutShiftEntry extends PerformanceEntry {
  value?: number;
  hadRecentInput?: boolean;
  sources?: RawLayoutShiftSource[];
}

/**
 * Computes the Core Web Vitals max session window CLS score (1s max gap, 5s max window).
 */
export function computeClsScore(
  entries: ReadonlyArray<{ value: number; startTime: number }>,
): number {
  if (entries.length === 0) return 0;

  const sorted = [...entries].sort((a, b) => a.startTime - b.startTime);
  let maxSessionValue = 0;
  let sessionValue = 0;
  let sessionFirstTime = 0;
  let sessionLastTime = 0;

  for (const entry of sorted) {
    if (!Number.isFinite(entry.value) || entry.value <= 0 || !Number.isFinite(entry.startTime)) {
      continue;
    }
    if (
      sessionValue > 0 &&
      entry.startTime - sessionLastTime < 1000 &&
      entry.startTime - sessionFirstTime < 5000
    ) {
      sessionValue += entry.value;
      sessionLastTime = entry.startTime;
    } else {
      sessionValue = entry.value;
      sessionFirstTime = entry.startTime;
      sessionLastTime = entry.startTime;
    }
    if (sessionValue > maxSessionValue) {
      maxSessionValue = sessionValue;
    }
  }

  return Number(maxSessionValue.toFixed(4));
}

function toRectSnapshot(rect?: DOMRectReadOnly): ClsRectSnapshot {
  if (!rect) return { x: 0, y: 0, width: 0, height: 0 };
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

export function formatClsEntry(
  entry: RawLayoutShiftEntry,
  ctx: ScanContext,
  includeRefs: boolean,
): ClsIssue | null {
  if (entry.hadRecentInput) return null;
  const value = typeof entry.value === "number" ? entry.value : 0;
  if (value <= 0) return null;

  const rawSources = Array.isArray(entry.sources) ? entry.sources : [];
  const sources: ClsSourceInfo[] = [];
  let ignoredCount = 0;

  for (const src of rawSources) {
    const node = src.node;
    if (typeof Element !== "undefined" && node instanceof Element && isIgnoredElement(node)) {
      ignoredCount++;
      continue;
    }

    const previousRect = toRectSnapshot(src.previousRect);
    const currentRect = toRectSnapshot(src.currentRect);
    const isEl = typeof Element !== "undefined" && node instanceof Element;
    const selector = isEl ? ctx.getSelector(node) : "unknown";
    const reactSource = isEl ? ctx.getReact(node) : undefined;

    const sourceInfo: ClsSourceInfo = {
      selector,
      previousRect,
      currentRect,
      dx: currentRect.x - previousRect.x,
      dy: currentRect.y - previousRect.y,
      ...(reactSource ? { reactSource } : {}),
    };
    if (includeRefs && isEl) {
      attachNonEnumerable(sourceInfo, "elementRef", makeElementWeakRef(node));
    }
    sources.push(sourceInfo);
  }

  if (rawSources.length > 0 && ignoredCount === rawSources.length) {
    return null;
  }

  const primary = sources[0];
  const vectorSummary = primary
    ? ` (${primary.selector} shifted dx=${primary.dx}px, dy=${primary.dy}px)`
    : "";

  return {
    type: "cls",
    value: Number(value.toFixed(4)),
    startTime: Math.round(entry.startTime),
    hadRecentInput: false,
    sources,
    message: `Layout shift score ${value.toFixed(4)}${vectorSummary}.`,
    suggestedFix: primary
      ? `Reserve explicit width/height or min-height above ${primary.selector} (e.g. aspect-ratio or skeleton placeholder) before content/images load.`
      : "Reserve explicit dimensions on async-loaded media, banners, and fonts to prevent layout shifts.",
  };
}
