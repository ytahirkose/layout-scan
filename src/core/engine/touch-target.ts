import type { TouchTargetIssue } from "../../types";
import {
  attachNonEnumerable,
  DISABLED_CONTROL_SELECTOR,
  getComposedParent,
  getLayoutViewport,
  isBrowser,
  makeElementWeakRef,
} from "./dom";
import { round1 } from "./numbers";
import { createScanContext } from "./scan-context";
import { hasNoBox, isNonReplacedInline, readStyleProperty } from "./styles";
import type { ScanContext } from "./types";
import { isAriaHidden, isRendered, isVisuallyHidden } from "./visibility";
import { DEFAULT_MAX_DEPTH, walkElements } from "./walk";

const WCAG_AA_TOUCH_TARGET_PX = 24;

const DEFAULT_MOBILE_TOUCH_TARGET_PX = 44;

const MOBILE_TABLET_MAX_WIDTH = 1024;

const MAX_CROWDING_INTERACTIVE_COUNT = 2000;

const INTERACTIVE_SELECTOR =
  'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])';

export function resolveMinTouchTargetPx(viewportWidth: number, explicit?: number): number {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  return viewportWidth > MOBILE_TABLET_MAX_WIDTH
    ? WCAG_AA_TOUCH_TARGET_PX
    : DEFAULT_MOBILE_TOUCH_TARGET_PX;
}

function isDisabledControl(el: Element): boolean {
  return el.matches(DISABLED_CONTROL_SELECTOR);
}

function isInteractiveCandidate(el: Element): boolean {
  if (typeof el.matches !== "function") return false;
  if (isDisabledControl(el) || isAriaHidden(el)) return false;
  const tag = el.tagName.toUpperCase();
  if (tag === "INPUT" && (el.getAttribute("type") ?? "").toLowerCase() === "hidden") {
    return false;
  }
  try {
    return el.matches(INTERACTIVE_SELECTOR);
  } catch {
    return false;
  }
}

function areNestedElements(a: Element, b: Element): boolean {
  if (a === b) return true;
  let cursor: Element | null = getComposedParent(a);
  let hops = 0;
  while (cursor && hops < 64) {
    if (cursor === b) return true;
    cursor = getComposedParent(cursor);
    hops++;
  }
  cursor = getComposedParent(b);
  hops = 0;
  while (cursor && hops < 64) {
    if (cursor === a) return true;
    cursor = getComposedParent(cursor);
    hops++;
  }
  return false;
}

export interface InteractiveCandidate {
  el: Element;
  rect: DOMRect;
  /**
   * `true` for targets exempt from WCAG 2.5.8 sizing (inline links inside a sentence). They
   * still count as neighbors for other targets' spacing checks but are never reported.
   */
  exempt?: boolean;
}

function hasNonWhitespaceTextSibling(el: Element): boolean {
  const parent = el.parentNode;
  if (!parent) return false;
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node !== el && node.nodeType === 3 && node.textContent?.trim()) {
      return true;
    }
  }
  return false;
}

/**
 * WCAG 2.5.8 "Inline" exception: a link rendered inline inside a sentence/paragraph whose size
 * is constrained by the surrounding line-height. Detected as an inline-level `<a>` / `role=link`
 * with non-whitespace text next to it (walking up through at most 3 inline wrappers such as
 * `<strong>` / `<em>`).
 */
function isInlineTextLink(el: Element, style: CSSStyleDeclaration, ctx: ScanContext): boolean {
  const tag = el.tagName.toUpperCase();
  if (tag !== "A" && el.getAttribute("role") !== "link") return false;
  const display = readStyleProperty(style, "display");
  // jsdom (tests) reports '' for anchors; real browsers always resolve `inline`.
  if (display !== "inline" && display !== "") return false;
  let node: Element | null = el;
  for (let hops = 0; node && hops < 4; hops++) {
    if (hasNonWhitespaceTextSibling(node)) return true;
    const parent: Element | null = node.parentElement;
    if (!parent) return false;
    const parentStyle = ctx.getStyle(parent);
    const parentDisplay = parentStyle ? readStyleProperty(parentStyle, "display") : "";
    if (parentDisplay !== "inline" && parentDisplay !== "") {
      return false;
    }
    node = parent;
  }
  return false;
}

/**
 * Clickable area of a target where it is larger than its own box: an inline link around an image
 * (the box of the `<a>` is only one line high), or an input inside its `<label>`.
 */
function getHitRect(
  el: Element,
  rect: DOMRect,
  style: CSSStyleDeclaration,
  ctx: ScanContext,
): DOMRect {
  const parts: Element[] = [];
  const addClickableChildren = (parent: Element): void => {
    for (const child of Array.from(parent.children)) {
      const childStyle = ctx.getStyle(child);
      if (!childStyle || !isRendered(child, childStyle, ctx)) continue;
      if (readStyleProperty(childStyle, "pointer-events") === "none") continue;
      parts.push(child);
      if (hasNoBox(childStyle) || isNonReplacedInline(child, childStyle))
        addClickableChildren(child);
    }
  };
  if (readStyleProperty(style, "display") === "inline") addClickableChildren(el);
  if (el.tagName.toUpperCase() === "INPUT") {
    // A click on a label only reaches its one labeled control.
    const label = el.closest("label");
    if (label?.control === el) parts.push(label);
  }
  let { left, top, right, bottom } = rect;
  for (const part of parts) {
    const box = ctx.getRect(part);
    if (!box || box.width <= 0 || box.height <= 0) continue;
    left = Math.min(left, box.left);
    top = Math.min(top, box.top);
    right = Math.max(right, box.right);
    bottom = Math.max(bottom, box.bottom);
  }
  if (left === rect.left && top === rect.top && right === rect.right && bottom === rect.bottom) {
    return rect;
  }
  const merged = {
    x: left,
    y: top,
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
  return { ...merged, toJSON: () => merged };
}

/** Collects a touch-target candidate (skipping visually hidden ones, flagging inline links as exempt). */
export function collectTouchCandidate(
  el: Element,
  style: CSSStyleDeclaration,
  ctx: ScanContext,
  candidates: InteractiveCandidate[],
): void {
  if (!isInteractiveCandidate(el)) return;
  const ownRect = ctx.getRect(el);
  if (!ownRect || ownRect.width <= 0 || ownRect.height <= 0) return;
  if (isVisuallyHidden(el, style, ctx)) return;
  const rect = getHitRect(el, ownRect, style, ctx);
  candidates.push(isInlineTextLink(el, style, ctx) ? { el, rect, exempt: true } : { el, rect });
}

/** Distance from point (px, py) to the nearest point of `rect` (0 when inside). */
function pointToRectDistance(px: number, py: number, rect: DOMRect): number {
  const dx = Math.max(rect.left - px, 0, px - rect.right);
  const dy = Math.max(rect.top - py, 0, py - rect.bottom);
  return Math.hypot(dx, dy);
}

export function buildTouchTargetIssues(
  candidates: InteractiveCandidate[],
  minRequired: number,
  ctx: ScanContext,
  includeRefs: boolean,
): TouchTargetIssue[] {
  const issues: TouchTargetIssue[] = [];
  const checkCrowding = candidates.length <= MAX_CROWDING_INTERACTIVE_COUNT;
  const radius = WCAG_AA_TOUCH_TARGET_PX / 2;
  const isUndersized = (r: DOMRect): boolean =>
    r.width < WCAG_AA_TOUCH_TARGET_PX || r.height < WCAG_AA_TOUCH_TARGET_PX;

  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    if (!item || item.exempt) continue;
    const { el, rect } = item;
    const width = rect.width;
    const height = rect.height;
    if (width <= 0 || height <= 0) continue;
    if (width >= minRequired && height >= minRequired) continue;

    const isUndersizedTarget = isUndersized(rect);
    const roundedW = round1(width);
    const roundedH = round1(height);

    let nearestNeighborSelector: string | undefined;
    let nearestNeighborGapPx: number | undefined;
    let crowded = false;

    if (isUndersizedTarget && checkCrowding) {
      // WCAG 2.2 SC 2.5.8 spacing exception: a 24px-diameter circle centred on this target's
      // bounding box must not intersect another target, nor the 24px circle of another
      // undersized target.
      const cx = rect.left + width / 2;
      const cy = rect.top + height / 2;
      let minGap = Infinity;
      let nearestEl: Element | null = null;
      for (let j = 0; j < candidates.length; j++) {
        if (i === j) continue;
        const other = candidates[j];
        if (!other) continue;
        const b = other.rect;
        let violates = pointToRectDistance(cx, cy, b) < radius;
        if (!violates && isUndersized(b)) {
          const ox = b.left + b.width / 2;
          const oy = b.top + b.height / 2;
          violates = Math.hypot(cx - ox, cy - oy) < WCAG_AA_TOUCH_TARGET_PX;
        }
        if (!violates) continue;
        if (areNestedElements(el, other.el)) continue;
        const dx = Math.max(0, Math.max(rect.left - b.right, b.left - rect.right));
        const dy = Math.max(0, Math.max(rect.top - b.bottom, b.top - rect.bottom));
        const gap = Math.hypot(dx, dy);
        if (gap < minGap) {
          minGap = gap;
          nearestEl = other.el;
        }
      }
      if (nearestEl) {
        crowded = true;
        nearestNeighborSelector = ctx.getSelector(nearestEl);
        nearestNeighborGapPx = Math.round(minGap);
      }
    }

    // Undersized (< 24px) targets fail WCAG 2.2 AA only when the spacing exception also fails
    // (or cannot be verified because the page has too many interactive elements).
    const passesSpacingException = isUndersizedTarget && checkCrowding && !crowded;
    const isAaError = isUndersizedTarget && !passesSpacingException;
    const severity: TouchTargetIssue["severity"] = isAaError ? "error" : "warning";

    const selector = ctx.getSelector(el);
    const reactSource = ctx.getReact(el);
    const crowdingNote = crowded
      ? ` and is crowded near ${nearestNeighborSelector} (${nearestNeighborGapPx}px gap; 24px spacing circles intersect)`
      : "";
    const aaNote = isAaError
      ? ", fails WCAG 2.2 AA 24px minimum"
      : passesSpacingException
        ? ", passes WCAG 2.2 AA only via the 24px spacing exception"
        : "";
    const message = `${selector} is ${roundedW}x${roundedH}px (below ${minRequired}x${minRequired}px${aaNote})${crowdingNote}.`;
    const suggestedFix = crowded
      ? `Increase ${selector} hit area to at least ${minRequired}x${minRequired}px (min-width/min-height or padding) and add spacing from ${nearestNeighborSelector} (currently ${nearestNeighborGapPx}px gap).`
      : `Increase ${selector} hit area to at least ${minRequired}x${minRequired}px (e.g. min-width: ${minRequired}px; min-height: ${minRequired}px; or padding).`;

    const issue: TouchTargetIssue = {
      type: "touch-target",
      selector,
      width: roundedW,
      height: roundedH,
      minRequired,
      severity,
      ...(crowded
        ? {
            crowded: true,
            nearestNeighborSelector,
            nearestNeighborGapPx,
          }
        : {}),
      ...(passesSpacingException ? { spacingException: true } : {}),
      ...(reactSource ? { reactSource } : {}),
      message,
      suggestedFix,
    };
    if (includeRefs) {
      attachNonEnumerable(issue, "elementRef", makeElementWeakRef(el));
    }
    issues.push(issue);
  }

  return issues;
}

/**
 * Scans `root` for visible interactive elements (`button`, `a[href]`, `input:not([type="hidden"])`,
 * `select`, `textarea`, `[role="button"]`, `[role="link"]`, `[tabindex]:not([tabindex="-1"])`)
 * smaller than `minTouchTargetPx` (default `44` on mobile/tablet viewports `<= 1024px`, `24` on desktop).
 *
 * Targets below `24px` are marked `severity: 'error'` (WCAG 2.2 AA SC 2.5.8 failure) and include
 * crowding/spacing diagnostics against the nearest non-nested interactive neighbor when `< 24px` apart.
 * Targets `>= 24px` and `< minTouchTargetPx` are marked `severity: 'warning'`.
 */
export function findSmallTouchTargets(
  root?: Element | Document,
  minTouchTargetPx?: number,
  maxDepth: number = DEFAULT_MAX_DEPTH,
): TouchTargetIssue[] {
  if (!isBrowser()) return [];
  const scanRoot = root ?? document;

  const { width: viewportWidth } = getLayoutViewport();
  const minRequired = resolveMinTouchTargetPx(viewportWidth, minTouchTargetPx);
  const ctx = createScanContext();
  const candidates: InteractiveCandidate[] = [];

  walkElements(scanRoot, maxDepth, (el) => {
    if (el === document.documentElement || el === document.body) return;
    const style = ctx.getStyle(el);
    if (!style || !isRendered(el, style, ctx)) return;
    collectTouchCandidate(el, style, ctx, candidates);
  });

  return buildTouchTargetIssues(candidates, minRequired, ctx, true);
}
