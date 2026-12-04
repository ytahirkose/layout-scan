import { formatForAgent } from '../core/agent-format';
import { isBrowser, isIgnoredElement } from '../core/dom';
import { diagnoseStackingContext } from '../detectors/stacking';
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

const HUD_STYLES = `
:host {
  all: initial;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
.ls-highlights {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483645;
  overflow: hidden;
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
.ls-cls-svg {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
}
.ls-panel {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483647;
  width: 340px;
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
.ls-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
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
  background: rgba(2, 6, 23, 0.75);
  border: 1px solid rgba(168, 85, 247, 0.4);
  border-radius: 6px;
  font-size: 11px;
  word-break: break-word;
}
.ls-inspect-card strong { color: #e879f9; }
.ls-close {
  background: transparent;
  border: none;
  color: #94a3b8;
  cursor: pointer;
  font-size: 14px;
  padding: 0 4px;
}
`;

function safeQuerySelector(selector: string): Element | null {
  try {
    return document.querySelector(selector);
  } catch {
    return null;
  }
}

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  return false;
}

/**
 * Mounts an isolated Shadow DOM diagnostic HUD (`data-layout-scan-ignore="true"`)
 * with live issue badges, highlight overlays, click-to-inspect `z-index` traps,
 * and 1-click Copy Root Cause for AI agents.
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

  const panel = document.createElement('div');
  panel.className = 'ls-panel';

  const header = document.createElement('div');
  header.className = 'ls-header';
  const title = document.createElement('span');
  title.className = 'ls-title';
  title.textContent = 'layout-scan';
  const closeBtn = document.createElement('button');
  closeBtn.className = 'ls-close';
  closeBtn.type = 'button';
  closeBtn.title = 'Close layout-scan HUD';
  closeBtn.textContent = '×';
  header.append(title, closeBtn);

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

  panel.append(header, badges, actions, inspectCard);
  shadow.append(styleEl, highlightsLayer, panel);

  const mountTarget = document.body || document.documentElement;
  mountTarget.appendChild(host);

  let currentReport = initialReport;
  let inspectMode = false;

  const setBadgeValue = (el: HTMLElement, value: number, display?: string) => {
    el.textContent = display ?? String(value);
    el.className = `ls-badge-val ${value > 0 ? 'ls-val-danger' : 'ls-val-ok'}`;
  };

  const renderHighlights = (report: LayoutReport) => {
    highlightsLayer.replaceChildren();

    const addRectHighlight = (
      selector: string,
      kind: 'overflow' | 'sticky' | 'stacking',
      label: string,
    ) => {
      const target = safeQuerySelector(selector);
      if (!target || isIgnoredElement(target)) return;
      const rect = target.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) return;

      const box = document.createElement('div');
      box.className = `ls-box ls-box-${kind}`;
      box.style.left = `${rect.left}px`;
      box.style.top = `${rect.top}px`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;

      const tag = document.createElement('span');
      tag.className = `ls-tag ls-tag-${kind}`;
      tag.textContent = label;
      box.appendChild(tag);
      highlightsLayer.appendChild(box);
    };

    for (const item of report.overflow) {
      addRectHighlight(item.selector, 'overflow', `+${item.overflowPx}px`);
    }
    for (const item of report.sticky) {
      addRectHighlight(item.selector, 'sticky', `sticky:${item.reason}`);
    }
    for (const item of report.stacking) {
      addRectHighlight(item.selector, 'stacking', `z:${item.zIndex} trapped`);
    }

    if (report.cls.length > 0 && typeof document.createElementNS === 'function') {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'ls-cls-svg');
      for (const shift of report.cls) {
        for (const src of shift.sources) {
          const x1 = src.previousRect.x + src.previousRect.width / 2;
          const y1 = src.previousRect.y + src.previousRect.height / 2;
          const x2 = src.currentRect.x + src.currentRect.width / 2;
          const y2 = src.currentRect.y + src.currentRect.height / 2;
          const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
          line.setAttribute('x1', String(x1));
          line.setAttribute('y1', String(y1));
          line.setAttribute('x2', String(x2));
          line.setAttribute('y2', String(y2));
          line.setAttribute('stroke', '#38bdf8');
          line.setAttribute('stroke-width', '2');
          line.setAttribute('stroke-dasharray', '4 2');
          svg.appendChild(line);
        }
      }
      highlightsLayer.appendChild(svg);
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
    renderHighlights(report);
  };

  const onDocumentClick = (event: MouseEvent) => {
    if (!inspectMode) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (host.contains(target) || isIgnoredElement(target)) return;

    event.preventDefault();
    event.stopPropagation();

    const diagnosis = diagnoseStackingContext(target);
    renderDiagnosis(diagnosis);
    inspectMode = false;
    inspectBtn.classList.remove('ls-btn-active');
    inspectBtn.textContent = 'Z-Index Inspect';
  };

  inspectBtn.addEventListener('click', () => {
    inspectMode = !inspectMode;
    inspectBtn.classList.toggle('ls-btn-active', inspectMode);
    inspectBtn.textContent = inspectMode ? 'Click element...' : 'Z-Index Inspect';
    if (!inspectMode) {
      inspectCard.hidden = true;
    }
  });

  rescanBtn.addEventListener('click', () => {
    const nextReport = options.onRescan();
    update(nextReport);
  });

  copyBtn.addEventListener('click', async () => {
    const formatted = formatForAgent(currentReport);
    const copied = await copyText(formatted);
    copyBtn.textContent = copied ? 'Copied!' : 'Formatted (Check Console)';
    if (!copied && typeof console !== 'undefined') {
      console.info(formatted);
    }
    setTimeout(() => {
      copyBtn.textContent = 'Copy for Agent';
    }, 1500);
  });

  const destroy = () => {
    document.removeEventListener('click', onDocumentClick, true);
    host.remove();
  };

  closeBtn.addEventListener('click', () => {
    destroy();
    options.onClose?.();
  });

  document.addEventListener('click', onDocumentClick, true);
  update(initialReport);

  return { update, destroy };
}
