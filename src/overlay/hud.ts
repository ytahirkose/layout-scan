import { formatForAgent } from "../core/agent-format";
import { isBrowser } from "../core/engine/dom";
import { isIgnoredElement } from "../core/engine/ignore";
import { diagnoseStackingContextDetailed } from "../core/engine/stacking-context";
import { LAYOUT_SCAN_VERSION } from "../core/version";
import type { LayoutReport, StackingDiagnosis } from "../types";
import { drawHighlights, type InspectedState } from "./highlights";
import { HUD_STYLES } from "./hud-styles";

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

/**
 * Copies diagnostic text using `navigator.clipboard.writeText` with an offscreen
 * `<textarea>` + `document.execCommand('copy')` fallback for HTTP/localhost contexts.
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (typeof document !== "undefined" && typeof document.execCommand === "function") {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("data-layout-scan-ignore", "true");
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    textarea.style.top = "0";
    textarea.style.opacity = "0";
    const target = document.body || document.documentElement;
    target.appendChild(textarea);
    textarea.focus();
    textarea.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      textarea.remove();
    }
  }

  return false;
}

/**
 * Mounts an isolated Shadow DOM diagnostic HUD (`data-layout-scan-ignore="true"`)
 * with live issue badges, WeakRef-locked scroll-synced highlights, CLS vector arrows,
 * Z-Index Inspect hover preview + dual-highlight connector, minimize-to-pill (`Alt+Shift+L`),
 * and 1-click Copy for Agent.
 */
export function mountHud(initialReport: LayoutReport, options: HudOptions): HudController {
  if (!isBrowser()) {
    return { update: () => {}, destroy: () => {} };
  }

  const existing = document.getElementById("layout-scan-hud-root");
  if (existing) existing.remove();

  const host = document.createElement("div");
  host.id = "layout-scan-hud-root";
  host.setAttribute("data-layout-scan-ignore", "true");

  const shadow = host.attachShadow({ mode: "open" });
  const styleEl = document.createElement("style");
  styleEl.textContent = HUD_STYLES;

  const highlightsLayer = document.createElement("div");
  highlightsLayer.className = "ls-highlights";

  const hoverLayer = document.createElement("div");
  hoverLayer.className = "ls-hover-layer";

  const panel = document.createElement("div");
  panel.className = "ls-panel";

  // Full panel content wrapper
  const fullBody = document.createElement("div");

  const header = document.createElement("div");
  header.className = "ls-header";
  const title = document.createElement("span");
  title.className = "ls-title";
  title.textContent = `layout-scan v${LAYOUT_SCAN_VERSION}`;

  const controls = document.createElement("div");
  controls.className = "ls-header-controls";

  const minimizeBtn = document.createElement("button");
  minimizeBtn.className = "ls-icon-btn ls-minimize";
  minimizeBtn.type = "button";
  minimizeBtn.title = "Minimize HUD (Alt+Shift+L)";
  minimizeBtn.setAttribute("aria-label", "Minimize layout-scan HUD");
  minimizeBtn.textContent = "–";

  const closeBtn = document.createElement("button");
  closeBtn.className = "ls-icon-btn ls-close";
  closeBtn.type = "button";
  closeBtn.title = "Close layout-scan HUD";
  closeBtn.setAttribute("aria-label", "Close layout-scan HUD");
  closeBtn.textContent = "×";

  controls.append(minimizeBtn, closeBtn);
  header.append(title, controls);

  const badges = document.createElement("div");
  badges.className = "ls-badges";

  const createBadge = (label: string) => {
    const box = document.createElement("div");
    box.className = "ls-badge";
    const lbl = document.createElement("span");
    lbl.className = "ls-badge-label";
    lbl.textContent = label;
    const val = document.createElement("span");
    val.className = "ls-badge-val";
    box.append(lbl, val);
    badges.appendChild(box);
    return val;
  };

  const overflowVal = createBadge("Overflow");
  const stickyVal = createBadge("Sticky");
  const stackingVal = createBadge("Z-Index");
  const clsVal = createBadge("CLS");

  const actions = document.createElement("div");
  actions.className = "ls-actions";

  const inspectBtn = document.createElement("button");
  inspectBtn.className = "ls-btn";
  inspectBtn.type = "button";
  inspectBtn.textContent = "Z-Index Inspect";

  const rescanBtn = document.createElement("button");
  rescanBtn.className = "ls-btn";
  rescanBtn.type = "button";
  rescanBtn.textContent = "Rescan";

  const copyBtn = document.createElement("button");
  copyBtn.className = "ls-btn ls-btn-primary";
  copyBtn.type = "button";
  copyBtn.textContent = "Copy for Agent";

  actions.append(inspectBtn, rescanBtn, copyBtn);

  const inspectCard = document.createElement("div");
  inspectCard.className = "ls-inspect-card";
  inspectCard.hidden = true;

  fullBody.append(header, badges, actions, inspectCard);

  // Minimized pill view
  const pillBtn = document.createElement("button");
  pillBtn.className = "ls-pill-btn";
  pillBtn.type = "button";
  pillBtn.title = "Expand layout-scan HUD (Alt+Shift+L)";
  pillBtn.hidden = true;

  const pillDot = document.createElement("span");
  pillDot.className = "ls-dot ls-dot-ok";
  const pillLabel = document.createElement("span");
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

  let inspectedState: InspectedState | null = null;

  const setBadgeValue = (el: HTMLElement, value: number, display?: string) => {
    el.textContent = display ?? String(value);
    el.className = `ls-badge-val ${value > 0 ? "ls-val-danger" : "ls-val-ok"}`;
  };

  const syncPill = (report: LayoutReport) => {
    const hasBugs = report.totalIssues > 0;
    pillDot.className = `ls-dot ${hasBugs ? "ls-dot-danger" : "ls-dot-ok"}`;
    pillLabel.textContent = `layout-scan · ${report.totalIssues} issue${report.totalIssues === 1 ? "" : "s"}`;
  };

  const setMinimized = (next: boolean) => {
    minimized = next;
    fullBody.hidden = minimized;
    pillBtn.hidden = !minimized;
    panel.classList.toggle("ls-panel-pill", minimized);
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
    inspectBtn.classList.toggle("ls-btn-active", active);
    inspectBtn.textContent = active ? "Click element (Esc)..." : "Z-Index Inspect";

    if (active) {
      if (previousDocCursor === null) {
        previousDocCursor = document.documentElement?.style.cursor ?? "";
      }
      if (document.documentElement) {
        document.documentElement.style.cursor = "crosshair";
      }
    } else {
      if (document.documentElement && previousDocCursor !== null) {
        document.documentElement.style.cursor = previousDocCursor;
        previousDocCursor = null;
      }
      clearHoverPreview();
    }
  };

  const renderHighlights = (report: LayoutReport) => {
    drawHighlights(highlightsLayer, report, inspectedState);
  };

  const scheduleReposition = () => {
    if (repositionRaf !== null) return;
    if (typeof requestAnimationFrame === "function") {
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

    const heading = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = `${diagnosis.elementSelector} (z-index: ${diagnosis.zIndex})`;
    heading.appendChild(strong);

    const cause = document.createElement("div");
    cause.textContent = diagnosis.rootCause;

    const fix = document.createElement("div");
    fix.textContent = `Fix: ${diagnosis.suggestedFix}`;

    inspectCard.append(heading, cause, fix);

    if (diagnosis.stackingChain.length > 1) {
      const chain = document.createElement("div");
      chain.className = "ls-chain-note";
      chain.textContent = `Chain: ${diagnosis.stackingChain
        .map((c) => `${c.selector} (${c.property}: ${c.value})`)
        .join(" -> ")}`;
      inspectCard.appendChild(chain);
    }

    if (diagnosis.reactSource) {
      const reactLine = document.createElement("div");
      reactLine.textContent = `React: <${diagnosis.reactSource.componentName}>${
        diagnosis.reactSource.fileName
          ? ` (${diagnosis.reactSource.fileName}${
              diagnosis.reactSource.lineNumber ? `:${diagnosis.reactSource.lineNumber}` : ""
            })`
          : ""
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

    const box = document.createElement("div");
    box.className = "ls-hover-box";
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;

    const detailed = diagnoseStackingContextDetailed(target);
    const label = document.createElement("div");
    label.className = "ls-hover-label";
    const trapSummary = detailed.diagnosis.trappedBy
      ? `trapped by ${detailed.diagnosis.trappedBy.selector}`
      : "root context";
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
      targetRef: typeof WeakRef !== "undefined" ? new WeakRef(target) : undefined,
      trapRef:
        detailed.trappedByElement && typeof WeakRef !== "undefined"
          ? new WeakRef(detailed.trappedByElement)
          : undefined,
      diagnosis: detailed.diagnosis,
    };

    renderDiagnosis(detailed.diagnosis);
    setInspectMode(false);
    renderHighlights(currentReport);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && inspectMode) {
      event.preventDefault();
      setInspectMode(false);
      return;
    }
    if (
      event.altKey &&
      event.shiftKey &&
      (event.code === "KeyL" || event.key.toLowerCase() === "l")
    ) {
      event.preventDefault();
      setMinimized(!minimized);
    }
  };

  inspectBtn.addEventListener("click", () => {
    const next = !inspectMode;
    setInspectMode(next);
    if (!next) {
      inspectCard.hidden = true;
      inspectedState = null;
      renderHighlights(currentReport);
    }
  });

  minimizeBtn.addEventListener("click", () => {
    setMinimized(true);
  });

  pillBtn.addEventListener("click", () => {
    setMinimized(false);
  });

  rescanBtn.addEventListener("click", () => {
    const nextReport = options.onRescan();
    update(nextReport);
  });

  copyBtn.addEventListener("click", async () => {
    const formatted = formatForAgent(currentReport);
    const copied = await copyText(formatted);
    if (destroyed) return;
    copyBtn.textContent = copied ? "Copied!" : "Formatted (Check Console)";
    if (!copied && typeof console !== "undefined") {
      console.info(formatted);
    }
    if (copyResetTimer !== null) {
      clearTimeout(copyResetTimer);
    }
    copyResetTimer = setTimeout(() => {
      copyResetTimer = null;
      if (!destroyed) {
        copyBtn.textContent = "Copy for Agent";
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
    if (repositionRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(repositionRaf);
      repositionRaf = null;
    }
    setInspectMode(false);
    document.removeEventListener("click", onDocumentClick, true);
    document.removeEventListener("pointermove", onHoverMove, true);
    document.removeEventListener("mousemove", onHoverMove, true);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("scroll", scheduleReposition, true);
    window.removeEventListener("resize", scheduleReposition);
    host.remove();
  };

  closeBtn.addEventListener("click", () => {
    destroy();
    options.onClose?.();
  });

  document.addEventListener("click", onDocumentClick, true);
  document.addEventListener("pointermove", onHoverMove, { capture: true, passive: true });
  document.addEventListener("mousemove", onHoverMove, { capture: true, passive: true });
  document.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("scroll", scheduleReposition, { capture: true, passive: true });
  window.addEventListener("resize", scheduleReposition, { passive: true });
  update(initialReport);

  return { update, destroy };
}
