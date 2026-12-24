import { getComposedParent, isBrowser } from "./dom";
import { clamp01 } from "./numbers";
import type { ScanContext } from "./types";

const FLEX_OR_GRID_DISPLAYS = new Set(["flex", "inline-flex", "grid", "inline-grid"]);

export const TABLE_PART_DISPLAYS: ReadonlySet<string> = new Set([
  "table-row",
  "table-row-group",
  "table-header-group",
  "table-footer-group",
]);

const REPLACED_TAGS = new Set([
  "IMG",
  "VIDEO",
  "CANVAS",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "AUDIO",
  "SVG",
  "INPUT",
]);

export const CONTENT_VISIBILITY_CONTAINED: ReadonlySet<string> = new Set(["auto", "hidden"]);

const PAINT_CONTAINMENT_RE = /\b(paint|strict|content)\b/i;

/**
 * Safely reads `getComputedStyle` for an element when in a browser context.
 */
export function getSafeComputedStyle(el: Element): CSSStyleDeclaration | null {
  if (!isBrowser() || typeof window.getComputedStyle !== "function") {
    return null;
  }
  try {
    return window.getComputedStyle(el);
  } catch {
    return null;
  }
}

/**
 * Reads a CSS property value cleanly across standard `CSSStyleDeclaration` fields and `getPropertyValue`.
 */
export function readStyleProperty(style: CSSStyleDeclaration, prop: string): string {
  const value = style.getPropertyValue(prop);
  if (value) return value.trim();
  const camel = prop.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
  const raw = (style as unknown as Record<string, unknown>)[camel];
  return typeof raw === "string" ? raw.trim() : "";
}

export function isNonReplacedInline(el: Element, style: CSSStyleDeclaration): boolean {
  return (
    readStyleProperty(style, "display") === "inline" && !REPLACED_TAGS.has(el.tagName.toUpperCase())
  );
}

/** `display: contents` generates no box: opacity, filter, z-index, contain, ... do nothing on it. */
export function hasNoBox(style: CSSStyleDeclaration): boolean {
  return readStyleProperty(style, "display") === "contents";
}

/** Containment does not apply to non-replaced inline boxes, table rows and row groups. */
export function ignoresContainment(el: Element, style: CSSStyleDeclaration): boolean {
  return (
    isNonReplacedInline(el, style) || TABLE_PART_DISPLAYS.has(readStyleProperty(style, "display"))
  );
}

export function hasPaintContainment(el: Element, style: CSSStyleDeclaration): boolean {
  return (
    (PAINT_CONTAINMENT_RE.test(readStyleProperty(style, "contain")) ||
      CONTENT_VISIBILITY_CONTAINED.has(readStyleProperty(style, "content-visibility"))) &&
    !hasNoBox(style) &&
    !ignoresContainment(el, style)
  );
}

/** Style of the nearest ancestor that generates a box (skips `display: contents` wrappers). */
export function getBoxParentStyle(el: Element, ctx: ScanContext): CSSStyleDeclaration | null {
  for (let parent = getComposedParent(el); parent; parent = getComposedParent(parent)) {
    const style = ctx.getStyle(parent);
    if (!style || !hasNoBox(style)) return style ?? null;
  }
  return null;
}

export function isFlexOrGrid(style: CSSStyleDeclaration | null | undefined): boolean {
  return (
    Boolean(style) &&
    FLEX_OR_GRID_DISPLAYS.has(readStyleProperty(style as CSSStyleDeclaration, "display"))
  );
}

export function isFlexOrGridItem(el: Element, ctx: ScanContext): boolean {
  return isFlexOrGrid(getBoxParentStyle(el, ctx));
}

/**
 * With `overflow: visible` on `<html>`, the overflow of `<body>` applies to the viewport:
 * `<body>` itself is no scroll container and does not affect `position: sticky`.
 */
export function isBodyOverflowPropagated(ctx: ScanContext): boolean {
  const rootStyle = ctx.getStyle(document.documentElement);
  if (!rootStyle) return false;
  const { overflowX, overflowY } = readOverflowValues(rootStyle);
  const isVisible = (value: string): boolean => value === "" || value === "visible";
  return isVisible(overflowX) && isVisible(overflowY);
}

export function readOverflowValues(style: CSSStyleDeclaration): {
  overflow: string;
  overflowX: string;
  overflowY: string;
} {
  const overflow = readStyleProperty(style, "overflow");
  const tokens = overflow ? overflow.split(/\s+/).filter(Boolean) : [];
  const tokenX = tokens[0] ?? "";
  const tokenY = tokens[1] ?? tokens[0] ?? "";
  const overflowX = readStyleProperty(style, "overflow-x") || tokenX;
  const overflowY = readStyleProperty(style, "overflow-y") || tokenY;
  return { overflow, overflowX, overflowY };
}

export function readOpacity(style: CSSStyleDeclaration): number {
  const raw = readStyleProperty(style, "opacity");
  if (!raw) return 1;
  const parsed = raw.endsWith("%") ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw);
  return Number.isFinite(parsed) ? clamp01(parsed) : 1;
}
