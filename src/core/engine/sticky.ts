import type { StickyIssue } from "../../types";
import { attachNonEnumerable, getComposedParent, isBrowser, makeElementWeakRef } from "./dom";
import { createScanContext } from "./scan-context";
import {
  isBodyOverflowPropagated,
  readOverflowValues,
  readStyleProperty,
  TABLE_PART_DISPLAYS,
} from "./styles";
import type { ScanContext } from "./types";
import { isRendered } from "./visibility";
import { DEFAULT_MAX_DEPTH, walkElements } from "./walk";

const OVERFLOW_SCROLL_VALUES = new Set(["auto", "scroll"]);

function isAutoOrEmpty(value: string): boolean {
  return !value || value === "auto";
}

function parseExplicitPx(value: string): number | null {
  if (!value || value === "auto" || value === "none") return null;
  if (value.endsWith("px")) {
    const parsed = Number.parseFloat(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

export function inspectStickyForElement(
  el: Element,
  style: CSSStyleDeclaration,
  ctx: ScanContext,
  includeRefs: boolean,
): StickyIssue[] {
  if (readStyleProperty(style, "position") !== "sticky") return [];

  const issues: StickyIssue[] = [];
  const selector = ctx.getSelector(el);
  const reactSource = ctx.getReact(el);
  const elRef = includeRefs ? makeElementWeakRef(el) : undefined;

  const top = readStyleProperty(style, "top");
  const bottom = readStyleProperty(style, "bottom");
  const left = readStyleProperty(style, "left");
  const right = readStyleProperty(style, "right");

  const hasVerticalInset = !isAutoOrEmpty(top) || !isAutoOrEmpty(bottom);
  const hasHorizontalInset = !isAutoOrEmpty(left) || !isAutoOrEmpty(right);
  const isHorizontalOnly = hasHorizontalInset && !hasVerticalInset;

  // 1. Missing inset check
  if (!hasVerticalInset && !hasHorizontalInset) {
    const issue: StickyIssue = {
      type: "sticky",
      selector,
      reason: "missing-inset",
      ...(reactSource ? { reactSource } : {}),
      message: `${selector} has position: sticky but all insets (top, bottom, left, right) are auto.`,
      suggestedFix: `Add an explicit inset such as top: 0 (or bottom/left/right) on ${selector}.`,
    };
    if (elRef) attachNonEnumerable(issue, "elementRef", elRef);
    issues.push(issue);
  }

  // 2. Ancestor overflow check (Note: `overflow: clip` does NOT break sticky!)
  let ancestor: Element | null = getComposedParent(el);
  while (ancestor && ancestor !== document.documentElement) {
    if (ancestor === document.body && isBodyOverflowPropagated(ctx)) break;
    const ancStyle = ctx.getStyle(ancestor);
    if (ancStyle) {
      const { overflow, overflowX, overflowY } = readOverflowValues(ancStyle);

      const canScrollY =
        ancestor.clientHeight > 0 && ancestor.scrollHeight > ancestor.clientHeight + 1;
      const canScrollX =
        ancestor.clientWidth > 0 && ancestor.scrollWidth > ancestor.clientWidth + 1;

      // `overflow-x: hidden; overflow-y: auto` is a working scroll panel for `top: 0`.
      const scrollsOnStickyAxis = isHorizontalOnly
        ? canScrollX && OVERFLOW_SCROLL_VALUES.has(overflowX)
        : hasVerticalInset && canScrollY && OVERFLOW_SCROLL_VALUES.has(overflowY);
      if (scrollsOnStickyAxis) break;

      // Check `hidden` first so browser-coerced `overflow-y: auto` from `overflow-x: hidden` blames `overflow-x: hidden`.
      let hiddenBlocker: { prop: string; val: string } | null = null;
      if (overflow === "hidden") {
        hiddenBlocker = { prop: "overflow", val: "hidden" };
      } else if (overflowX === "hidden") {
        hiddenBlocker = { prop: "overflow-x", val: "hidden" };
      } else if (overflowY === "hidden") {
        hiddenBlocker = { prop: "overflow-y", val: "hidden" };
      }

      if (hiddenBlocker) {
        const blockingSelector = ctx.getSelector(ancestor);
        const blockingReactSource = ctx.getReact(ancestor);
        const issue: StickyIssue = {
          type: "sticky",
          selector,
          reason: "ancestor-overflow",
          blockingSelector,
          overflowProperty: hiddenBlocker.prop,
          overflowValue: hiddenBlocker.val,
          ...(reactSource ? { reactSource } : {}),
          ...(blockingReactSource ? { blockingReactSource } : {}),
          message: `${selector} (position: sticky) is blocked by ancestor ${blockingSelector} with ${hiddenBlocker.prop}: hidden, which creates an unscrollable container.`,
          suggestedFix: `Replace ${hiddenBlocker.prop}: hidden with ${hiddenBlocker.prop}: clip (if only clipping visuals) or remove overflow from ${blockingSelector}.`,
        };
        if (elRef) attachNonEnumerable(issue, "elementRef", elRef);
        if (includeRefs) {
          attachNonEnumerable(issue, "blockingElementRef", makeElementWeakRef(ancestor));
        }
        issues.push(issue);
        break;
      }

      // Next check `auto` / `scroll` (do NOT falsely flag intentional scrollable containers!).
      const hasScrollableAuto =
        OVERFLOW_SCROLL_VALUES.has(overflowX) ||
        OVERFLOW_SCROLL_VALUES.has(overflowY) ||
        OVERFLOW_SCROLL_VALUES.has(overflow);

      if (hasScrollableAuto) {
        const worksInContainer = isHorizontalOnly
          ? canScrollX
          : hasVerticalInset
            ? canScrollY
            : canScrollY || canScrollX;

        if (worksInContainer) {
          // Sticky attaches cleanly to this intentional scroll container; stop walking.
          break;
        }

        const scrollBlocker = OVERFLOW_SCROLL_VALUES.has(overflow)
          ? { prop: "overflow", val: overflow }
          : isHorizontalOnly && OVERFLOW_SCROLL_VALUES.has(overflowX)
            ? { prop: "overflow-x", val: overflowX }
            : OVERFLOW_SCROLL_VALUES.has(overflowY)
              ? { prop: "overflow-y", val: overflowY }
              : { prop: "overflow-x", val: overflowX };

        const blockingSelector = ctx.getSelector(ancestor);
        const blockingReactSource = ctx.getReact(ancestor);
        const issue: StickyIssue = {
          type: "sticky",
          selector,
          reason: "ancestor-overflow",
          blockingSelector,
          overflowProperty: scrollBlocker.prop,
          overflowValue: scrollBlocker.val,
          ...(reactSource ? { reactSource } : {}),
          ...(blockingReactSource ? { blockingReactSource } : {}),
          message: `${selector} (position: sticky) is scoped to ancestor ${blockingSelector} (${scrollBlocker.prop}: ${scrollBlocker.val}) with no scroll room along the sticky axis.`,
          suggestedFix: `Remove ${scrollBlocker.prop}: ${scrollBlocker.val} from ${blockingSelector} (or use overflow: clip) if ${selector} is meant to stick to the viewport scroll.`,
        };
        if (elRef) attachNonEnumerable(issue, "elementRef", elRef);
        if (includeRefs) {
          attachNonEnumerable(issue, "blockingElementRef", makeElementWeakRef(ancestor));
        }
        issues.push(issue);
        break;
      }
    }
    ancestor = getComposedParent(ancestor);
  }

  // 3. Axis-aware no-scroll-room check inside the containing block: the parent, or the table for
  // table cells, rows and row groups.
  let parent = getComposedParent(el);
  while (parent) {
    const display = ctx.getStyle(parent);
    if (!display || !TABLE_PART_DISPLAYS.has(readStyleProperty(display, "display"))) break;
    parent = getComposedParent(parent);
  }
  if (parent && parent !== document.documentElement && parent !== document.body) {
    const stickyRect = ctx.getRect(el);
    const parentRect = ctx.getRect(parent);
    const parentStyle = ctx.getStyle(parent);
    // A parent that scrolls itself has its whole scrollable area as room.
    const parentOverflow = parentStyle ? readOverflowValues(parentStyle) : null;
    const scrollRoomY = OVERFLOW_SCROLL_VALUES.has(parentOverflow?.overflowY ?? "")
      ? parent.scrollHeight
      : 0;
    const scrollRoomX = OVERFLOW_SCROLL_VALUES.has(parentOverflow?.overflowX ?? "")
      ? parent.scrollWidth
      : 0;

    if (stickyRect && parentRect) {
      const hasMeasuredVert = parentRect.height > 0 || stickyRect.height > 0;
      const explicitParentHeight = parentStyle
        ? parseExplicitPx(readStyleProperty(parentStyle, "height"))
        : null;
      const explicitStickyHeight = parseExplicitPx(readStyleProperty(style, "height"));
      const parentHeight = hasMeasuredVert
        ? Math.max(parentRect.height, scrollRoomY)
        : (explicitParentHeight ?? 0);
      const stickyHeight = hasMeasuredVert ? stickyRect.height : (explicitStickyHeight ?? 0);
      const canCheckVert =
        hasMeasuredVert || (explicitParentHeight !== null && explicitStickyHeight !== null);
      const noVertRoom = canCheckVert && parentHeight > 0 && parentHeight <= stickyHeight + 1;

      const hasMeasuredHoriz = parentRect.width > 0 || stickyRect.width > 0;
      const explicitParentWidth = parentStyle
        ? parseExplicitPx(readStyleProperty(parentStyle, "width"))
        : null;
      const explicitStickyWidth = parseExplicitPx(readStyleProperty(style, "width"));
      const parentWidth = hasMeasuredHoriz
        ? Math.max(parentRect.width, scrollRoomX)
        : (explicitParentWidth ?? 0);
      const stickyWidth = hasMeasuredHoriz ? stickyRect.width : (explicitStickyWidth ?? 0);
      const canCheckHoriz =
        hasMeasuredHoriz || (explicitParentWidth !== null && explicitStickyWidth !== null);
      const noHorizRoom = canCheckHoriz && parentWidth > 0 && parentWidth <= stickyWidth + 1;

      const failedAxis = isHorizontalOnly
        ? noHorizRoom
        : hasVerticalInset && hasHorizontalInset
          ? noVertRoom && noHorizRoom
          : noVertRoom;

      if (failedAxis) {
        const parentSelector = ctx.getSelector(parent);
        const dimLabel = isHorizontalOnly
          ? `${Math.round(stickyWidth)}px wide vs ${Math.round(parentWidth)}px`
          : `${Math.round(stickyHeight)}px tall vs ${Math.round(parentHeight)}px`;
        const issue: StickyIssue = {
          type: "sticky",
          selector,
          reason: "no-scroll-room",
          blockingSelector: parentSelector,
          ...(reactSource ? { reactSource } : {}),
          message: `${selector} (${dimLabel}) fills its parent ${parentSelector}, leaving zero scroll room to stick.`,
          suggestedFix: `Ensure ${parentSelector} is ${isHorizontalOnly ? "wider" : "taller"} than ${selector} (or avoid stretch alignment on ${selector} inside a flex/grid container).`,
        };
        if (elRef) attachNonEnumerable(issue, "elementRef", elRef);
        if (includeRefs) {
          attachNonEnumerable(issue, "blockingElementRef", makeElementWeakRef(parent));
        }
        issues.push(issue);
      }
    }
  }

  return issues;
}

/**
 * Scans `root` for `position: sticky` elements that fail to stick due to ancestor `overflow: hidden`,
 * non-scrolling `overflow: auto|scroll` containers on the sticky axis, missing inset offsets,
 * or insufficient parent scroll room along the active sticky axis.
 * Note: `overflow: clip` is NOT flagged because it does not break `position: sticky`.
 */
export function findBrokenSticky(
  root?: Element | Document,
  maxDepth: number = DEFAULT_MAX_DEPTH,
): StickyIssue[] {
  if (!isBrowser()) return [];
  const scanRoot = root ?? document;

  const ctx = createScanContext();
  const issues: StickyIssue[] = [];

  walkElements(scanRoot, maxDepth, (el) => {
    const style = ctx.getStyle(el);
    if (!style || !isRendered(el, style, ctx)) return;
    const found = inspectStickyForElement(el, style, ctx, true);
    for (const item of found) issues.push(item);
  });

  return issues;
}
