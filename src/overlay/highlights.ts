import { isIgnoredElement } from "../core/engine/ignore";
import type { LayoutReport, StackingDiagnosis } from "../types";

const SVG_NS = "http://www.w3.org/2000/svg";
/** Upper bound on CLS ghost vectors drawn by the HUD (newest first win). */
const MAX_DRAWN_CLS_SHIFTS = 20;

/** The element picked with Z-Index Inspect and the ancestor that traps it. */
export interface InspectedState {
  targetRef: WeakRef<Element> | undefined;
  trapRef: WeakRef<Element> | undefined;
  diagnosis: StackingDiagnosis;
}

function safeQuerySelector(selector: string): Element | null {
  try {
    return document.querySelector(selector);
  } catch {
    return null;
  }
}

function resolveIssueElement(ref: WeakRef<Element> | undefined, selector: string): Element | null {
  const derefed = ref?.deref();
  if (derefed?.isConnected) {
    return derefed;
  }
  return safeQuerySelector(selector);
}

function createArrowMarker(id: string, color: string): SVGMarkerElement {
  const marker = document.createElementNS(SVG_NS, "marker");
  marker.setAttribute("id", id);
  marker.setAttribute("markerWidth", "8");
  marker.setAttribute("markerHeight", "8");
  marker.setAttribute("refX", "6");
  marker.setAttribute("refY", "3");
  marker.setAttribute("orient", "auto");
  marker.setAttribute("markerUnits", "strokeWidth");

  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M0,0 L0,6 L7,3 z");
  path.setAttribute("fill", color);
  marker.appendChild(path);
  return marker;
}

function addHighlightBox(
  layer: HTMLElement,
  target: Element | null,
  cssClass: string,
  tagClass: string,
  label: string,
): DOMRect | null {
  if (!target?.isConnected || isIgnoredElement(target)) return null;
  const rect = target.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return null;

  const box = document.createElement("div");
  box.className = `ls-box ${cssClass}`;
  box.style.left = `${rect.left}px`;
  box.style.top = `${rect.top}px`;
  box.style.width = `${rect.width}px`;
  box.style.height = `${rect.height}px`;

  const tag = document.createElement("span");
  tag.className = `ls-tag ${tagClass}`;
  tag.textContent = label;
  box.appendChild(tag);
  layer.appendChild(box);
  return rect;
}

/** Redraws every highlight box, the CLS ghosts and arrows, and the inspect connector. */
export function drawHighlights(
  layer: HTMLElement,
  report: LayoutReport,
  inspectedState: InspectedState | null,
): void {
  layer.replaceChildren();

  for (const item of report.overflow) {
    const target = resolveIssueElement(item.elementRef, item.selector);
    addHighlightBox(layer, target, "ls-box-overflow", "ls-tag-overflow", `+${item.overflowPx}px`);
  }
  for (const item of report.sticky) {
    const target = resolveIssueElement(item.elementRef, item.selector);
    addHighlightBox(layer, target, "ls-box-sticky", "ls-tag-sticky", `sticky:${item.reason}`);
  }
  for (const item of report.stacking) {
    const target = resolveIssueElement(item.elementRef, item.selector);
    addHighlightBox(
      layer,
      target,
      "ls-box-stacking",
      "ls-tag-stacking",
      item.severity === "high" ? `fixed/z:${item.zIndex} trapped` : `z:${item.zIndex} trapped`,
    );
  }

  // Dual-highlight active inspected target + trapping ancestor
  let inspectConnector: { from: DOMRect; to: DOMRect } | null = null;
  if (inspectedState) {
    const { targetRef, trapRef, diagnosis } = inspectedState;
    const inspectedEl = resolveIssueElement(targetRef, diagnosis.elementSelector);
    const inspectedRect = addHighlightBox(
      layer,
      inspectedEl,
      "ls-box-inspect-target",
      "ls-tag-inspect-target",
      `target z:${diagnosis.zIndex}`,
    );
    if (diagnosis.trappedBy) {
      const trapEl = resolveIssueElement(trapRef, diagnosis.trappedBy.selector);
      const trapRect = addHighlightBox(
        layer,
        trapEl,
        "ls-box-inspect-trap",
        "ls-tag-inspect-trap",
        `trap (${diagnosis.trappedBy.property}: ${diagnosis.trappedBy.value})`,
      );
      if (inspectedRect && trapRect) {
        inspectConnector = { from: inspectedRect, to: trapRect };
      }
    }
  }

  if (
    (report.cls.length > 0 || inspectConnector !== null) &&
    typeof document.createElementNS === "function"
  ) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "ls-cls-svg");

    const defs = document.createElementNS(SVG_NS, "defs");
    defs.append(
      createArrowMarker("ls-cls-arrow", "#38bdf8"),
      createArrowMarker("ls-trap-arrow", "#f59e0b"),
    );
    svg.appendChild(defs);

    // Only the most recent shifts are drawn: every frame re-reads their live rects.
    for (const shift of report.cls.slice(-MAX_DRAWN_CLS_SHIFTS)) {
      for (const src of shift.sources) {
        // Ghost outline of pre-shift position
        const ghost = document.createElementNS(SVG_NS, "rect");
        ghost.setAttribute("x", String(src.previousRect.x));
        ghost.setAttribute("y", String(src.previousRect.y));
        ghost.setAttribute("width", String(Math.max(1, src.previousRect.width)));
        ghost.setAttribute("height", String(Math.max(1, src.previousRect.height)));
        ghost.setAttribute("fill", "rgba(56, 189, 248, 0.08)");
        ghost.setAttribute("stroke", "#38bdf8");
        ghost.setAttribute("stroke-width", "1.5");
        ghost.setAttribute("stroke-dasharray", "4 3");
        ghost.setAttribute("rx", "3");
        svg.appendChild(ghost);

        const liveEl = src.elementRef?.deref();
        const liveRect = liveEl?.isConnected ? liveEl.getBoundingClientRect() : null;
        const destRect = liveRect
          ? {
              x: liveRect.left,
              y: liveRect.top,
              width: liveRect.width,
              height: liveRect.height,
            }
          : src.currentRect;

        const x1 = src.previousRect.x + src.previousRect.width / 2;
        const y1 = src.previousRect.y + src.previousRect.height / 2;
        const x2 = destRect.x + destRect.width / 2;
        const y2 = destRect.y + destRect.height / 2;

        const line = document.createElementNS(SVG_NS, "line");
        line.setAttribute("x1", String(x1));
        line.setAttribute("y1", String(y1));
        line.setAttribute("x2", String(x2));
        line.setAttribute("y2", String(y2));
        line.setAttribute("stroke", "#38bdf8");
        line.setAttribute("stroke-width", "2");
        line.setAttribute("stroke-dasharray", "4 2");
        line.setAttribute("marker-end", "url(#ls-cls-arrow)");
        svg.appendChild(line);

        const deltaParts: string[] = [];
        if (src.dy !== 0) deltaParts.push(`dy:${src.dy > 0 ? "+" : ""}${src.dy}px`);
        if (src.dx !== 0) deltaParts.push(`dx:${src.dx > 0 ? "+" : ""}${src.dx}px`);
        const badge = document.createElement("div");
        badge.className = "ls-cls-badge";
        badge.textContent = `CLS ${shift.value.toFixed(3)}${deltaParts.length > 0 ? ` · ${deltaParts.join(" ")}` : ""}`;
        badge.style.left = `${Math.max(4, Math.round((x1 + x2) / 2))}px`;
        badge.style.top = `${Math.max(4, Math.round((y1 + y2) / 2) - 10)}px`;
        layer.appendChild(badge);
      }
    }

    if (inspectConnector) {
      const { from, to } = inspectConnector;
      const x1 = from.left + from.width / 2;
      const y1 = from.top + from.height / 2;
      const x2 = to.left + to.width / 2;
      const y2 = to.top + to.height / 2;

      const connector = document.createElementNS(SVG_NS, "line");
      connector.setAttribute("x1", String(x1));
      connector.setAttribute("y1", String(y1));
      connector.setAttribute("x2", String(x2));
      connector.setAttribute("y2", String(y2));
      connector.setAttribute("stroke", "#f59e0b");
      connector.setAttribute("stroke-width", "2");
      connector.setAttribute("stroke-dasharray", "5 3");
      connector.setAttribute("marker-end", "url(#ls-trap-arrow)");
      svg.appendChild(connector);
    }

    layer.appendChild(svg);
  }
}
