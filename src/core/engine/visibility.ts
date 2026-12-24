import { getComposedParent } from "./dom";
import { getSafeComputedStyle, readStyleProperty } from "./styles";
import type { ScanContext } from "./types";

/** `isVisibleElement` with the style and rect caches of a scan. */
export function isRendered(
  el: Element,
  style?: CSSStyleDeclaration | null,
  ctx?: ScanContext,
): boolean {
  const computed = style ?? (ctx ? ctx.getStyle(el) : getSafeComputedStyle(el));
  if (!computed) return false;

  if (
    computed.display === "none" ||
    computed.visibility === "hidden" ||
    computed.visibility === "collapse"
  ) {
    return false;
  }

  if (computed.display === "contents") {
    return true;
  }

  const rect = ctx
    ? ctx.getRect(el)
    : typeof el.getBoundingClientRect === "function"
      ? el.getBoundingClientRect()
      : null;
  if (!rect) return false;
  return rect.width > 0 || rect.height > 0;
}

/**
 * Invisible boxes still widen their ancestors' scrollable overflow; they must never be blamed as
 * "content overflow" of an ancestor (e.g. a `visibility: hidden` submenu at `left: 100%`).
 */
export function isInvisibleBox(el: Element, style: CSSStyleDeclaration, ctx: ScanContext): boolean {
  if (style.display === "none" || style.display === "contents") return false;
  if (style.visibility === "hidden" || style.visibility === "collapse") return true;
  const opacity = Number.parseFloat(readStyleProperty(style, "opacity") || "1");
  if (Number.isFinite(opacity) && opacity <= 0) return true;
  return isVisuallyHidden(el, style, ctx);
}

export function isAriaHidden(el: Element): boolean {
  let node: Element | null = el;
  let hops = 0;
  while (node && hops < 32) {
    if (node.getAttribute("aria-hidden") === "true") return true;
    node = getComposedParent(node);
    hops++;
  }
  return false;
}

const ZERO_CLIP_RE = /^rect\(\s*0(?:px)?(?:[\s,]+0(?:px)?){3}\s*\)$/i;

const HIDDEN_CLIP_PATH_RE = /^inset\(\s*(?:50|100)%\s*\)$/i;

/**
 * Returns `true` for the "visually hidden" / screen-reader-only pattern (`.sr-only`,
 * `.visually-hidden`, unfocused skip links): a `<= 1x1px` box, a zero `clip: rect(0 0 0 0)`
 * on an absolutely positioned element, or `clip-path: inset(50%)`. Such elements are not
 * visible targets or visible text, so touch-target and contrast checks skip them.
 */
export function isVisuallyHidden(
  el: Element,
  style: CSSStyleDeclaration,
  ctx: ScanContext,
): boolean {
  const rect = ctx.getRect(el);
  if (rect && rect.width <= 1 && rect.height <= 1) return true;
  const position = readStyleProperty(style, "position");
  const clip = readStyleProperty(style, "clip");
  if ((position === "absolute" || position === "fixed") && clip && ZERO_CLIP_RE.test(clip)) {
    return true;
  }
  const clipPath = readStyleProperty(style, "clip-path");
  return Boolean(clipPath && HIDDEN_CLIP_PATH_RE.test(clipPath));
}

/**
 * Returns `true` when an element is rendered and visible (not `display: none`, `visibility: hidden`, or zero-rect).
 */
export function isVisibleElement(el: Element, style?: CSSStyleDeclaration | null): boolean {
  return isRendered(el, style);
}
