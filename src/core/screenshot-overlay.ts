import type { LayoutReport } from "../types";

export const ANNOTATION_OVERLAY_ID = "__layout-scan-screenshot-overlay";

export interface AnnotationOverlayItem {
  index: number;
  category: "overflow" | "sticky" | "stacking";
  color: string;
  background: string;
  selector: string;
  fallbackSelector?: string;
  label: string;
}

export interface AnnotationOverlayInput {
  overlayId: string;
  fullPage: boolean;
  items: AnnotationOverlayItem[];
}

/**
 * Builds deterministic red/amber/violet highlight items with `#1`, `#2`, ... badges
 * matching the issues in a `LayoutReport`.
 */
export function buildAnnotationOverlayInput(
  report: LayoutReport,
  fullPage = false,
): AnnotationOverlayInput {
  const items: AnnotationOverlayItem[] = [];
  let index = 1;

  for (const issue of report.overflow) {
    items.push({
      index: index++,
      category: "overflow",
      color: "#ef4444",
      background: "rgba(239, 68, 68, 0.12)",
      selector: issue.selector,
      label: `overflow +${issue.overflowPx}px`,
    });
  }

  for (const issue of report.sticky) {
    items.push({
      index: index++,
      category: "sticky",
      color: "#f59e0b",
      background: "rgba(245, 158, 11, 0.12)",
      selector: issue.blockingSelector || issue.selector,
      fallbackSelector: issue.selector,
      label: `sticky (${issue.reason})`,
    });
  }

  for (const issue of report.stacking) {
    items.push({
      index: index++,
      category: "stacking",
      color: "#8b5cf6",
      background: "rgba(139, 92, 246, 0.12)",
      selector: issue.selector,
      fallbackSelector: issue.trappedBySelector,
      label: `z-trap (${issue.trappedByProperty})`,
    });
  }

  return {
    overlayId: ANNOTATION_OVERLAY_ID,
    fullPage,
    items,
  };
}

/**
 * Self-contained DOM injector evaluated inside Playwright or CDP browser contexts
 * to render numbered issue boxes and pill badges prior to taking a screenshot.
 */
export function injectAnnotationOverlayInBrowser(input: AnnotationOverlayInput): number {
  const existing = document.getElementById(input.overlayId);
  if (existing) {
    existing.remove();
  }

  const root = document.body || document.documentElement;
  if (!root || input.items.length === 0) {
    return 0;
  }

  const overlay = document.createElement("div");
  overlay.id = input.overlayId;
  overlay.setAttribute("data-layout-scan-ignore", "true");
  overlay.style.position = input.fullPage ? "absolute" : "fixed";
  overlay.style.top = "0";
  overlay.style.left = "0";
  overlay.style.pointerEvents = "none";
  overlay.style.zIndex = "2147483647";

  if (input.fullPage) {
    const docEl = document.documentElement;
    const width = Math.max(docEl?.scrollWidth ?? 0, window.innerWidth || 0);
    const height = Math.max(docEl?.scrollHeight ?? 0, window.innerHeight || 0);
    overlay.style.width = `${width}px`;
    overlay.style.height = `${height}px`;
  } else {
    overlay.style.inset = "0";
  }

  // Resolves plain selectors and `host >>> inner` open-shadow-root selectors emitted by the engine.
  const resolveSelector = (selector: string): Element | null => {
    const segments = selector.split(">>>").map((segment) => segment.trim());
    let scope: Document | ShadowRoot | null = document;
    let found: Element | null = null;
    for (let i = 0; i < segments.length; i++) {
      if (!scope) return null;
      try {
        found = scope.querySelector(segments[i] as string);
      } catch {
        return null;
      }
      if (!found) return null;
      if (i < segments.length - 1) {
        scope = (found as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot ?? null;
      }
    }
    return found;
  };

  // Attach first and measure the overlay's own origin, so boxes line up even when <body>/<html>
  // is positioned, has margins, or is transformed (which re-anchors fixed/absolute descendants).
  root.appendChild(overlay);
  const originRect = overlay.getBoundingClientRect();
  const originX = Number.isFinite(originRect.left) ? originRect.left : 0;
  const originY = Number.isFinite(originRect.top) ? originRect.top : 0;
  let rendered = 0;

  for (const item of input.items) {
    let target: Element | null = resolveSelector(item.selector);
    if (!target && item.fallbackSelector) {
      target = resolveSelector(item.fallbackSelector);
    }
    if (!target) {
      continue;
    }

    const rect = target.getBoundingClientRect();
    const boxLeft = Math.round(rect.left - originX);
    const boxTop = Math.round(rect.top - originY);
    const boxWidth = Math.max(Math.round(rect.width), 16);
    const boxHeight = Math.max(Math.round(rect.height), 16);

    const box = document.createElement("div");
    box.setAttribute("data-layout-scan-overlay-item", String(item.index));
    box.setAttribute("data-layout-scan-category", item.category);
    box.setAttribute("data-layout-scan-color", item.color);
    box.style.position = "absolute";
    box.style.left = `${boxLeft}px`;
    box.style.top = `${boxTop}px`;
    box.style.width = `${boxWidth}px`;
    box.style.height = `${boxHeight}px`;
    box.style.border = `2px solid ${item.color}`;
    box.style.background = item.background;
    box.style.boxSizing = "border-box";
    box.style.borderRadius = "4px";
    box.style.pointerEvents = "none";

    const badge = document.createElement("span");
    badge.setAttribute("data-layout-scan-badge", String(item.index));
    badge.textContent = `#${item.index} ${item.label}`;
    badge.style.position = "absolute";
    badge.style.top = boxTop >= 22 ? "-20px" : "2px";
    badge.style.left = "0";
    badge.style.padding = "1px 7px";
    badge.style.borderRadius = "9999px";
    badge.style.background = item.color;
    badge.style.color = "#ffffff";
    badge.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    badge.style.fontSize = "11px";
    badge.style.fontWeight = "700";
    badge.style.lineHeight = "16px";
    badge.style.whiteSpace = "nowrap";
    badge.style.boxShadow = "0 2px 6px rgba(0, 0, 0, 0.35)";

    box.appendChild(badge);
    overlay.appendChild(box);
    rendered++;
  }

  if (rendered === 0) {
    overlay.remove();
    return 0;
  }

  return rendered;
}

/**
 * Self-contained DOM cleanup function removing the screenshot overlay container.
 */
export function removeAnnotationOverlayInBrowser(overlayId: string): void {
  document.getElementById(overlayId)?.remove();
}

/**
 * Builds a CDP `Runtime.evaluate` expression that injects the annotation overlay.
 */
export function getInjectAnnotationOverlayExpression(
  report: LayoutReport,
  fullPage = false,
): string {
  const input = buildAnnotationOverlayInput(report, fullPage);
  return `(${injectAnnotationOverlayInBrowser.toString()})(${JSON.stringify(input)})`;
}

/**
 * Builds a CDP `Runtime.evaluate` expression that removes the annotation overlay.
 */
export function getRemoveAnnotationOverlayExpression(
  overlayId: string = ANNOTATION_OVERLAY_ID,
): string {
  return `(${removeAnnotationOverlayInBrowser.toString()})(${JSON.stringify(overlayId)})`;
}
