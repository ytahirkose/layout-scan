import { formatForAgent } from '../core/agent-format';
import { isBrowser, isIgnoredElement } from '../core/dom';
import { LAYOUT_SCAN_VERSION } from '../core/version';
import { diagnoseStackingContextDetailed } from '../detectors/stacking';
import type { LayoutReport, StackingDiagnosis } from '../types';

export interface HudController {
  /** Updates badge counts, highlight boxes, and stored report. */
  update: (report: LayoutReport) => void;
  /** Unmounts the Shadow DOM HUD and cleans up all event listeners. */
  destroy: () => void;
}

export interface HudOptions {
  onRescan: () => LayoutReport;
  onClose?: () => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Upper bound on CLS ghost vectors drawn by the HUD (newest first win). */
const MAX_DRAWN_CLS_SHIFTS = 20;

const HUD_STYLES = `
[hidden] {
  display: none !important;
}
:host {
  all: initial;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
.ls-highlights,
.ls-hover-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483645;
  overflow: hidden;
}
.ls-hover-layer {
  z-index: 2147483646;
}
.ls-box {
  position: fixed;
  pointer-events: none;
  box-sizing: border-box;
  border-radius: 3px;
}
.ls-box-overflow {
  border: 2px solid #ef4444;
  background: rgba(239, 68, 68, 0.08);
}
.ls-box-sticky {
  border: 2px dashed #f59e0b;
  background: rgba(245, 158, 11, 0.08);
}
.ls-box-stacking {
  border: 2px solid #a855f7;
  background: rgba(168, 85, 247, 0.08);
}
.ls-box-inspect-target {
  border: 2px solid #a855f7;
  background: rgba(168, 85, 247, 0.14);
  box-shadow: 0 0 0 1px rgba(168, 85, 247, 0.45);
}
.ls-box-inspect-trap {
  border: 2px dashed #f59e0b;
  background: rgba(245, 158, 11, 0.1);
}
.ls-hover-box {
  position: fixed;
  pointer-events: none;
  box-sizing: border-box;
  border: 2px dashed #38bdf8;
  background: rgba(56, 189, 248, 0.1);
  border-radius: 3px;
}
.ls-hover-label {
  position: fixed;
  pointer-events: none;
  background: rgba(15, 23, 42, 0.94);
  color: #e0f2fe;
  border: 1px solid rgba(56, 189, 248, 0.55);
  border-radius: 4px;
  padding: 2px 6px;
  font-size: 10px;
  line-height: 14px;
  white-space: nowrap;
  z-index: 2147483646;
}
.ls-tag {
  position: absolute;
  top: -18px;
  left: 0;
  padding: 1px 5px;
  font-size: 10px;
  line-height: 14px;
  font-weight: 700;
  color: #fff;
  border-radius: 3px;
  white-space: nowrap;
}
.ls-tag-overflow { background: #dc2626; }
.ls-tag-sticky { background: #d97706; }
.ls-tag-stacking { background: #9333ea; }
.ls-tag-inspect-target { background: #9333ea; }
.ls-tag-inspect-trap { background: #d97706; }
.ls-cls-svg {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
}
.ls-cls-badge {
  position: fixed;
  pointer-events: none;
  background: rgba(14, 116, 144, 0.95);
  color: #ecfeff;
  border: 1px solid #38bdf8;
  border-radius: 4px;
  padding: 1px 5px;
  font-size: 10px;
  line-height: 14px;
  font-weight: 700;
  white-space: nowrap;
}
.ls-panel {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483647;
  box-sizing: border-box;
  width: 374px;
  max-width: calc(100vw - 32px);
  background: rgba(15, 23, 42, 0.96);
  color: #f8fafc;
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  padding: 10px 12px;
  font-size: 12px;
  line-height: 1.4;
  pointer-events: auto;
}
.ls-panel-pill {
  width: auto;
  padding: 6px 12px;
  border-radius: 999px;
}
.ls-pill-btn {
  appearance: none;
  background: transparent;
  border: none;
  color: #f8fafc;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  padding: 0;
}
.ls-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  display: inline-block;
}
.ls-dot-ok { background: #4ade80; }
.ls-dot-danger { background: #f87171; }
.ls-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.ls-header-controls {
  display: flex;
  align-items: center;
  gap: 4px;
}
.ls-title {
  font-weight: 700;
  font-size: 12px;
  letter-spacing: 0.02em;
  color: #38bdf8;
}
.ls-badges {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  margin-bottom: 8px;
}
.ls-badge {
  background: rgba(30, 41, 59, 0.9);
  border: 1px solid rgba(148, 163, 184, 0.2);
  border-radius: 6px;
  padding: 4px 6px;
  text-align: center;
}
.ls-badge-label {
  display: block;
  font-size: 9px;
  color: #94a3b8;
  text-transform: uppercase;
}
.ls-badge-val {
  font-size: 12px;
  font-weight: 700;
}
.ls-val-danger { color: #f87171; }
.ls-val-ok { color: #4ade80; }
.ls-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.ls-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: #1e293b;
  color: #f8fafc;
  border-radius: 6px;
  padding: 5px 8px;
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}
.ls-btn:hover { background: #334155; }
.ls-btn-active {
  background: #7c3aed;
  border-color: #a855f7;
  color: #fff;
}
.ls-btn-primary {
  background: #0284c7;
  border-color: #38bdf8;
  color: #fff;
}
.ls-inspect-card {
  margin-top: 8px;
  padding: 8px;
  background: rgba(2, 6, 23, 0.78);
  border: 1px solid rgba(168, 85, 247, 0.45);
  border-radius: 6px;
  font-size: 11px;
  word-break: break-word;
  max-height: 180px;
  overflow-y: auto;
}
.ls-inspect-card strong { color: #e879f9; }
.ls-chain-note {
  margin-top: 4px;
  color: #cbd5e1;
  font-size: 10px;
}
.ls-icon-btn {
  background: transparent;
  border: none;
  color: #94a3b8;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 4px;
}
.ls-icon-btn:hover {
  color: #f8fafc;
  background: rgba(148, 163, 184, 0.16);
}
`;

function safeQuerySelector(selector: string): Element | null {
  try {
    return document.querySelector(selector);
  } catch {
    return null;
  }
}

function resolveIssueElement(
  ref: WeakRef<Element> | undefined,
  selector: string,
): Element | null {
  const derefed = ref?.deref();
  if (derefed?.isConnected) {
    return derefed;
  }
  return safeQuerySelector(selector);
}

/**
 * Copies diagnostic text using `navigator.clipboard.writeText` with an offscreen
 * `<textarea>` + `document.execCommand('copy')` fallback for HTTP/localhost contexts.
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('data-layout-scan-ignore', 'true');
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    textarea.style.opacity = '0';
    const target = document.body || document.documentElement;
    target.appendChild(textarea);
    textarea.focus();
    textarea.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      textarea.remove();
    }
  }

  return false;
}

function createArrowMarker(id: string, color: string): SVGMarkerElement {
  const marker = document.createElementNS(SVG_NS, 'marker');
  marker.setAttribute('id', id);
  marker.setAttribute('markerWidth', '8');
  marker.setAttribute('markerHeight', '8');
  marker.setAttribute('refX', '6');
  marker.setAttribute('refY', '3');
  marker.setAttribute('orient', 'auto');
  marker.setAttribute('markerUnits', 'strokeWidth');

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M0,0 L0,6 L7,3 z');
  path.setAttribute('fill', color);
  marker.appendChild(path);
  return marker;
}

/**
 * Mounts an isolated Shadow DOM diagnostic HUD (`data-layout-scan-ignore="true"`)
 * with live issue badges, WeakRef-locked scroll-synced highlights, CLS vector arrows,
 * Z-Index Inspect hover preview + dual-highlight connector, minimize-to-pill (`Alt+Shift+L`),
 * and 1-click Copy for Agent.
 */
export function mountHud(
  initialReport: LayoutReport,
  options: HudOptions,
): HudController {
  if (!isBrowser()) {
    return { update: () => {}, destroy: () => {} };
  }

  const existing = document.getElementById('layout-scan-hud-root');
  if (existing) existing.remove();

  const host = document.createElement('div');
  host.id = 'layout-scan-hud-root';
  host.setAttribute('data-layout-scan-ignore', 'true');

  const shadow = host.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = HUD_STYLES;

  const highlightsLayer = document.createElement('div');
  highlightsLayer.className = 'ls-highlights';

  const hoverLayer = document.createElement('div');
  hoverLayer.className = 'ls-hover-layer';

  const panel = document.createElement('div');
  panel.className = 'ls-panel';

  // Full panel content wrapper
  const fullBody = document.createElement('div');

  const header = document.createElement('div');
  header.className = 'ls-header';
  const title = document.createElement('span');
  title.className = 'ls-title';
  title.textContent = `layout-scan v${LAYOUT_SCAN_VERSION}`;

  const controls = document.createElement('div');
  controls.className = 'ls-header-controls';

  const minimizeBtn = document.createElement('button');
  minimizeBtn.className = 'ls-icon-btn ls-minimize';
  minimizeBtn.type = 'button';
  minimizeBtn.title = 'Minimize HUD (Alt+Shift+L)';
  minimizeBtn.setAttribute('aria-label', 'Minimize layout-scan HUD');
  minimizeBtn.textContent = '–';

  const closeBtn = document.createElement('button');
  closeBtn.className = 'ls-icon-btn ls-close';
  closeBtn.type = 'button';
  closeBtn.title = 'Close layout-scan HUD';
  closeBtn.setAttribute('aria-label', 'Close layout-scan HUD');
  closeBtn.textContent = '×';

  controls.append(minimizeBtn, closeBtn);
  header.append(title, controls);

  const badges = document.createElement('div');
  badges.className = 'ls-badges';

  const createBadge = (label: string) => {
    const box = document.createElement('div');
    box.className = 'ls-badge';
    const lbl = document.createElement('span');
    lbl.className = 'ls-badge-label';
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = 'ls-badge-val';
    box.append(lbl, val);
    badges.appendChild(box);
    return val;
  };

  const overflowVal = createBadge('Overflow');
  const stickyVal = createBadge('Sticky');
  const stackingVal = createBadge('Z-Index');
  const clsVal = createBadge('CLS');

  const actions = document.createElement('div');
  actions.className = 'ls-actions';

  const inspectBtn = document.createElement('button');
  inspectBtn.className = 'ls-btn';
  inspectBtn.type = 'button';
  inspectBtn.textContent = 'Z-Index Inspect';

  const rescanBtn = document.createElement('button');
  rescanBtn.className = 'ls-btn';
  rescanBtn.type = 'button';
  rescanBtn.textContent = 'Rescan';

  const copyBtn = document.createElement('button');
  copyBtn.className = 'ls-btn ls-btn-primary';
  copyBtn.type = 'button';
  copyBtn.textContent = 'Copy for Agent';

  actions.append(inspectBtn, rescanBtn, copyBtn);

  const inspectCard = document.createElement('div');
  inspectCard.className = 'ls-inspect-card';
  inspectCard.hidden = true;

  fullBody.append(header, badges, actions, inspectCard);

  // Minimized pill view
  const pillBtn = document.createElement('button');
  pillBtn.className = 'ls-pill-btn';
  pillBtn.type = 'button';
  pillBtn.title = 'Expand layout-scan HUD (Alt+Shift+L)';
  pillBtn.hidden = true;

  const pillDot = document.createElement('span');
  pillDot.className = 'ls-dot ls-dot-ok';
  const pillLabel = document.createElement('span');
  pillLabel.textContent = `layout-scan v${LAYOUT_SCAN_VERSION}`;
  pillBtn.append(pillDot, pillLabel);

  panel.append(fullBody, pillBtn);
  shadow.append(styleEl, highlightsLayer, hoverLayer, panel);

  const mountTarget = document.body || document.documentElement;
  mountTarget.appendChild(host);

  let currentReport = initialReport;
  let inspectMode = false;
  let minimized = false;
  let previousDocCursor: string | null = null;
  let lastHoveredEl: Element | null = null;
  let repositionRaf: number | null = null;
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;

  let inspectedState: {
    targetRef: WeakRef<Element> | undefined;
    trapRef: WeakRef<Element> | undefined;
    diagnosis: StackingDiagnosis;
  } | null = null;

  const setBadgeValue = (el: HTMLElement, value: number, display?: string) => {
    el.textContent = display ?? String(value);
    el.className = `ls-badge-val ${value > 0 ? 'ls-val-danger' : 'ls-val-ok'}`;
  };

  const syncPill = (report: LayoutReport) => {
    const hasBugs = report.totalIssues > 0;
    pillDot.className = `ls-dot ${hasBugs ? 'ls-dot-danger' : 'ls-dot-ok'}`;
    pillLabel.textContent = `layout-scan · ${report.totalIssues} issue${report.totalIssues === 1 ? '' : 's'}`;
  };

  const setMinimized = (next: boolean) => {
    minimized = next;
    fullBody.hidden = minimized;
    pillBtn.hidden = !minimized;
    panel.classList.toggle('ls-panel-pill', minimized);
    if (minimized && inspectMode) {
      setInspectMode(false);
    }
  };

  const clearHoverPreview = () => {
    lastHoveredEl = null;
    hoverLayer.replaceChildren();
  };

  const setInspectMode = (active: boolean) => {
    inspectMode = active;
    inspectBtn.classList.toggle('ls-btn-active', active);
    inspectBtn.textContent = active ? 'Click element (Esc)...' : 'Z-Index Inspect';

    if (active) {
      if (previousDocCursor === null) {
        previousDocCursor = document.documentElement?.style.cursor ?? '';
      }
      if (document.documentElement) {
        document.documentElement.style.cursor = 'crosshair';
      }
    } else {
      if (document.documentElement && previousDocCursor !== null) {
        document.documentElement.style.cursor = previousDocCursor;
        previousDocCursor = null;
      }
      clearHoverPreview();
    }
  };

  const addHighlightBox = (
    target: Element | null,
    cssClass: string,
    tagClass: string,
    label: string,
  ): DOMRect | null => {
    if (!target?.isConnected || isIgnoredElement(target)) return null;
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) return null;

    const box = document.createElement('div');
    box.className = `ls-box ${cssClass}`;
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;

    const tag = document.createElement('span');
    tag.className = `ls-tag ${tagClass}`;
    tag.textContent = label;
    box.appendChild(tag);
    highlightsLayer.appendChild(box);
    return rect;
  };

  const renderHighlights = (report: LayoutReport) => {
    highlightsLayer.replaceChildren();

    for (const item of report.overflow) {
      const target = resolveIssueElement(item.elementRef, item.selector);
      addHighlightBox(
        target,
        'ls-box-overflow',
        'ls-tag-overflow',
        `+${item.overflowPx}px`,
      );
    }
    for (const item of report.sticky) {
      const target = resolveIssueElement(item.elementRef, item.selector);
      addHighlightBox(
        target,
        'ls-box-sticky',
        'ls-tag-sticky',
        `sticky:${item.reason}`,
      );
    }
    for (const item of report.stacking) {
      const target = resolveIssueElement(item.elementRef, item.selector);
      addHighlightBox(
        target,
        'ls-box-stacking',
        'ls-tag-stacking',
        item.severity === 'high' ? `fixed/z:${item.zIndex} trapped` : `z:${item.zIndex} trapped`,
      );
    }

    // Dual-highlight active inspected target + trapping ancestor
    let inspectConnector: { from: DOMRect; to: DOMRect } | null = null;
    if (inspectedState) {
      const { targetRef, trapRef, diagnosis } = inspectedState;
      const inspectedEl = resolveIssueElement(targetRef, diagnosis.elementSelector);
      const inspectedRect = addHighlightBox(
        inspectedEl,
        'ls-box-inspect-target',
        'ls-tag-inspect-target',
        `target z:${diagnosis.zIndex}`,
      );
      if (diagnosis.trappedBy) {
        const trapEl = resolveIssueElement(trapRef, diagnosis.trappedBy.selector);
        const trapRect = addHighlightBox(
          trapEl,
          'ls-box-inspect-trap',
          'ls-tag-inspect-trap',
          `trap (${diagnosis.trappedBy.property}: ${diagnosis.trappedBy.value})`,
        );
        if (inspectedRect && trapRect) {
          inspectConnector = { from: inspectedRect, to: trapRect };
        }
      }
    }

    if (
      (report.cls.length > 0 || inspectConnector !== null) &&
      typeof document.createElementNS === 'function'
    ) {
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('class', 'ls-cls-svg');

      const defs = document.createElementNS(SVG_NS, 'defs');
      defs.append(
        createArrowMarker('ls-cls-arrow', '#38bdf8'),
        createArrowMarker('ls-trap-arrow', '#f59e0b'),
      );
      svg.appendChild(defs);

      // Only the most recent shifts are drawn: every frame re-reads their live rects.
      for (const shift of report.cls.slice(-MAX_DRAWN_CLS_SHIFTS)) {
        for (const src of shift.sources) {
          // Ghost outline of pre-shift position
          const ghost = document.createElementNS(SVG_NS, 'rect');
          ghost.setAttribute('x', String(src.previousRect.x));
          ghost.setAttribute('y', String(src.previousRect.y));
          ghost.setAttribute('width', String(Math.max(1, src.previousRect.width)));
          ghost.setAttribute('height', String(Math.max(1, src.previousRect.height)));
          ghost.setAttribute('fill', 'rgba(56, 189, 248, 0.08)');
          ghost.setAttribute('stroke', '#38bdf8');
          ghost.setAttribute('stroke-width', '1.5');
          ghost.setAttribute('stroke-dasharray', '4 3');
          ghost.setAttribute('rx', '3');
          svg.appendChild(ghost);

          const liveEl = src.elementRef?.deref();
          const liveRect =
            liveEl?.isConnected ? liveEl.getBoundingClientRect() : null;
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

          const line = document.createElementNS(SVG_NS, 'line');
          line.setAttribute('x1', String(x1));
          line.setAttribute('y1', String(y1));
          line.setAttribute('x2', String(x2));
          line.setAttribute('y2', String(y2));
          line.setAttribute('stroke', '#38bdf8');
          line.setAttribute('stroke-width', '2');
          line.setAttribute('stroke-dasharray', '4 2');
          line.setAttribute('marker-end', 'url(#ls-cls-arrow)');
          svg.appendChild(line);

          const deltaParts: string[] = [];
          if (src.dy !== 0) deltaParts.push(`dy:${src.dy > 0 ? '+' : ''}${src.dy}px`);
          if (src.dx !== 0) deltaParts.push(`dx:${src.dx > 0 ? '+' : ''}${src.dx}px`);
          const badge = document.createElement('div');
          badge.className = 'ls-cls-badge';
          badge.textContent = `CLS ${shift.value.toFixed(3)}${deltaParts.length > 0 ? ` · ${deltaParts.join(' ')}` : ''}`;
          badge.style.left = `${Math.max(4, Math.round((x1 + x2) / 2))}px`;
          badge.style.top = `${Math.max(4, Math.round((y1 + y2) / 2) - 10)}px`;
          highlightsLayer.appendChild(badge);
        }
      }

      if (inspectConnector) {
        const { from, to } = inspectConnector;
        const x1 = from.left + from.width / 2;
        const y1 = from.top + from.height / 2;
        const x2 = to.left + to.width / 2;
        const y2 = to.top + to.height / 2;

        const connector = document.createElementNS(SVG_NS, 'line');
        connector.setAttribute('x1', String(x1));
        connector.setAttribute('y1', String(y1));
        connector.setAttribute('x2', String(x2));
        connector.setAttribute('y2', String(y2));
        connector.setAttribute('stroke', '#f59e0b');
        connector.setAttribute('stroke-width', '2');
        connector.setAttribute('stroke-dasharray', '5 3');
        connector.setAttribute('marker-end', 'url(#ls-trap-arrow)');
        svg.appendChild(connector);
      }

      highlightsLayer.appendChild(svg);
    }
  };

  const scheduleReposition = () => {
    if (repositionRaf !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      repositionRaf = requestAnimationFrame(() => {
        repositionRaf = null;
        renderHighlights(currentReport);
      });
    } else {
      renderHighlights(currentReport);
    }
  };

  const renderDiagnosis = (diagnosis: StackingDiagnosis) => {
    inspectCard.hidden = false;
    inspectCard.replaceChildren();

    const heading = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = `${diagnosis.elementSelector} (z-index: ${diagnosis.zIndex})`;
    heading.appendChild(strong);

    const cause = document.createElement('div');
    cause.textContent = diagnosis.rootCause;

    const fix = document.createElement('div');
    fix.textContent = `Fix: ${diagnosis.suggestedFix}`;

    inspectCard.append(heading, cause, fix);

    if (diagnosis.stackingChain.length > 1) {
      const chain = document.createElement('div');
      chain.className = 'ls-chain-note';
      chain.textContent = `Chain: ${diagnosis.stackingChain
        .map((c) => `${c.selector} (${c.property}: ${c.value})`)
        .join(' -> ')}`;
      inspectCard.appendChild(chain);
    }

    if (diagnosis.reactSource) {
      const reactLine = document.createElement('div');
      reactLine.textContent = `React: <${diagnosis.reactSource.componentName}>${
        diagnosis.reactSource.fileName
          ? ` (${diagnosis.reactSource.fileName}${
              diagnosis.reactSource.lineNumber ? `:${diagnosis.reactSource.lineNumber}` : ''
            })`
          : ''
      }`;
      inspectCard.appendChild(reactLine);
    }
  };

  const update = (report: LayoutReport) => {
    currentReport = report;
    setBadgeValue(overflowVal, report.overflow.length);
    setBadgeValue(stickyVal, report.sticky.length);
    setBadgeValue(stackingVal, report.stacking.length);
    setBadgeValue(clsVal, report.clsTotal, report.clsTotal.toFixed(3));
    syncPill(report);
    renderHighlights(report);
  };

  const onHoverMove = (event: MouseEvent) => {
    if (!inspectMode) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (host.contains(target) || isIgnoredElement(target)) {
      clearHoverPreview();
      return;
    }
    if (target === lastHoveredEl) return;
    lastHoveredEl = target;

    const rect = target.getBoundingClientRect();
    hoverLayer.replaceChildren();
    if (rect.width <= 0 && rect.height <= 0) return;

    const box = document.createElement('div');
    box.className = 'ls-hover-box';
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;

    const detailed = diagnoseStackingContextDetailed(target);
    const label = document.createElement('div');
    label.className = 'ls-hover-label';
    const trapSummary = detailed.diagnosis.trappedBy
      ? `trapped by ${detailed.diagnosis.trappedBy.selector}`
      : 'root context';
    label.textContent = `${detailed.diagnosis.elementSelector} · z:${detailed.diagnosis.zIndex} · ${trapSummary}`;
    label.style.left = `${Math.max(4, Math.min(rect.left, (window.innerWidth || 375) - 240))}px`;
    label.style.top = `${Math.max(4, rect.top - 22)}px`;

    hoverLayer.append(box, label);
  };

  const onDocumentClick = (event: MouseEvent) => {
    if (!inspectMode) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (host.contains(target) || isIgnoredElement(target)) return;

    event.preventDefault();
    event.stopPropagation();

    const detailed = diagnoseStackingContextDetailed(target);
    inspectedState = {
      targetRef: typeof WeakRef !== 'undefined' ? new WeakRef(target) : undefined,
      trapRef:
        detailed.trappedByElement && typeof WeakRef !== 'undefined'
          ? new WeakRef(detailed.trappedByElement)
          : undefined,
      diagnosis: detailed.diagnosis,
    };

    renderDiagnosis(detailed.diagnosis);
    setInspectMode(false);
    renderHighlights(currentReport);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && inspectMode) {
      event.preventDefault();
      setInspectMode(false);
      return;
    }
    if (
      event.altKey &&
      event.shiftKey &&
      (event.code === 'KeyL' || event.key.toLowerCase() === 'l')
    ) {
      event.preventDefault();
      setMinimized(!minimized);
    }
  };

  inspectBtn.addEventListener('click', () => {
    const next = !inspectMode;
    setInspectMode(next);
    if (!next) {
      inspectCard.hidden = true;
      inspectedState = null;
      renderHighlights(currentReport);
    }
  });

  minimizeBtn.addEventListener('click', () => {
    setMinimized(true);
  });

  pillBtn.addEventListener('click', () => {
    setMinimized(false);
  });

  rescanBtn.addEventListener('click', () => {
    const nextReport = options.onRescan();
    update(nextReport);
  });

  copyBtn.addEventListener('click', async () => {
    const formatted = formatForAgent(currentReport);
    const copied = await copyText(formatted);
    if (destroyed) return;
    copyBtn.textContent = copied ? 'Copied!' : 'Formatted (Check Console)';
    if (!copied && typeof console !== 'undefined') {
      console.info(formatted);
    }
    if (copyResetTimer !== null) {
      clearTimeout(copyResetTimer);
    }
    copyResetTimer = setTimeout(() => {
      copyResetTimer = null;
      if (!destroyed) {
        copyBtn.textContent = 'Copy for Agent';
      }
    }, 1500);
  });

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    if (copyResetTimer !== null) {
      clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
    if (repositionRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(repositionRaf);
      repositionRaf = null;
    }
    setInspectMode(false);
    document.removeEventListener('click', onDocumentClick, true);
    document.removeEventListener('pointermove', onHoverMove, true);
    document.removeEventListener('mousemove', onHoverMove, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('scroll', scheduleReposition, true);
    window.removeEventListener('resize', scheduleReposition);
    host.remove();
  };

  closeBtn.addEventListener('click', () => {
    destroy();
    options.onClose?.();
  });

  document.addEventListener('click', onDocumentClick, true);
  document.addEventListener('pointermove', onHoverMove, { capture: true, passive: true });
  document.addEventListener('mousemove', onHoverMove, { capture: true, passive: true });
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('scroll', scheduleReposition, { capture: true, passive: true });
  window.addEventListener('resize', scheduleReposition, { passive: true });
  update(initialReport);

  return { update, destroy };
}
