import type { ContrastIssue } from "../../types";
import {
  compositeOver,
  contrastRatio,
  parseCssColor,
  type RgbaColor,
  rgbToHex,
  suggestCompliantColor,
} from "./color";
import {
  attachNonEnumerable,
  DISABLED_CONTROL_SELECTOR,
  getComposedParent,
  isBrowser,
  makeElementWeakRef,
} from "./dom";
import { round1 } from "./numbers";
import { createScanContext } from "./scan-context";
import { isTopLayerElement } from "./stacking-context";
import { hasNoBox, readOpacity, readStyleProperty } from "./styles";
import type { ScanContext } from "./types";
import { isAriaHidden, isRendered, isVisuallyHidden } from "./visibility";
import { DEFAULT_MAX_DEPTH, walkElements } from "./walk";

const SKIP_CONTRAST_TAGS = new Set([
  "OPTION",
  "OPTGROUP",
  "INPUT",
  "SELECT",
  "TEXTAREA",
  "IMG",
  "VIDEO",
  "AUDIO",
  "CANVAS",
  "IFRAME",
  "HR",
  "BR",
]);

function parseFontSizePx(raw: string): number {
  if (!raw) return 16;
  const value = raw.trim().toLowerCase();
  const num = Number.parseFloat(value);
  if (!Number.isFinite(num) || num <= 0) return 16;
  if (value.endsWith("pt")) return num * (96 / 72);
  return num;
}

function isBoldFontWeight(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  if (value === "bold" || value === "bolder") return true;
  const num = Number.parseInt(value, 10);
  return Number.isFinite(num) && num >= 700;
}

function getDirectTextSample(el: Element): string | null {
  let text = "";
  for (let node = el.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 3 && node.textContent) {
      const trimmed = node.textContent.trim();
      if (trimmed) {
        text = text ? `${text} ${trimmed}` : trimmed;
        if (text.length >= 60) break;
      }
    }
  }
  if (!text) return null;
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

const WHITE_CANVAS: RgbaColor = { r: 255, g: 255, b: 255, a: 1 };

/** Chromium's dark-scheme `Canvas` color, used if the system color cannot be resolved. */
const DARK_CANVAS: RgbaColor = { r: 18, g: 18, b: 18, a: 1 };

const canvasColorCache = new WeakMap<ScanContext, RgbaColor>();

function prefersDarkScheme(): boolean {
  try {
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches === true
    );
  } catch {
    return false;
  }
}

/**
 * Resolves the page canvas color behind elements without any opaque background. Light pages
 * use white; pages that opt into a dark color scheme (`color-scheme` on `:root` or
 * `<meta name="color-scheme">`) get the browser's dark `Canvas` color, so default dark-mode
 * text is not reported as "white on white". Cached per scan.
 */
function resolveCanvasColor(ctx: ScanContext): RgbaColor {
  const cached = canvasColorCache.get(ctx);
  if (cached) return cached;
  let result = WHITE_CANVAS;
  try {
    const root = document.documentElement;
    const rootStyle = root ? ctx.getStyle(root) : null;
    const cssScheme = rootStyle ? readStyleProperty(rootStyle, "color-scheme") : "";
    const meta = document.querySelector('meta[name="color-scheme" i]');
    const metaScheme = meta?.getAttribute("content") ?? "";
    const scheme = cssScheme && cssScheme !== "normal" ? cssScheme : metaScheme;
    const tokens = scheme.toLowerCase().split(/\s+/).filter(Boolean);
    const hasDark = tokens.includes("dark");
    const hasLight = tokens.includes("light");
    const usesDark = hasDark && (!hasLight || prefersDarkScheme());
    if (usesDark && root) {
      result = DARK_CANVAS;
      // Read the exact system color through a temporary, ignored, invisible probe element.
      const probe = document.createElement("div");
      probe.setAttribute("data-layout-scan-ignore", "true");
      probe.setAttribute("aria-hidden", "true");
      probe.style.cssText =
        "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;background-color:Canvas";
      try {
        root.appendChild(probe);
        const resolved = parseCssColor(getComputedStyle(probe).backgroundColor);
        if (resolved && resolved.a >= 1) result = resolved;
      } finally {
        probe.remove();
      }
    }
  } catch {
    result = WHITE_CANVAS;
  }
  canvasColorCache.set(ctx, result);
  return result;
}

/** Without a background on `<html>`, the background of `<body>` is painted on the page canvas. */
function isBodyBackgroundPropagated(ctx: ScanContext): boolean {
  const rootStyle = ctx.getStyle(document.documentElement);
  if (!rootStyle) return false;
  const image = readStyleProperty(rootStyle, "background-image");
  const color = parseCssColor(readStyleProperty(rootStyle, "background-color") || "transparent");
  return (!image || image === "none") && color?.a === 0;
}

export function inspectContrastForElement(
  el: Element,
  style: CSSStyleDeclaration,
  ctx: ScanContext,
  includeRefs: boolean,
): ContrastIssue | null {
  if (el.namespaceURI === "http://www.w3.org/2000/svg") return null;
  if (SKIP_CONTRAST_TAGS.has(el.tagName.toUpperCase())) return null;
  // WCAG 1.4.3 exempts inactive controls, including the text elements inside them.
  if (el.closest(DISABLED_CONTROL_SELECTOR) || isAriaHidden(el)) return null;

  const textSample = getDirectTextSample(el);
  if (!textSample) return null;

  const rect = ctx.getRect(el);
  if (!rect || (rect.width <= 0 && rect.height <= 0)) return null;
  if (isVisuallyHidden(el, style, ctx)) return null;

  const fgRaw = parseCssColor(readStyleProperty(style, "color"));
  // Fully transparent glyphs (`color: transparent`, e.g. image-replacement or text revealed via
  // `background-clip: text` on an ancestor) have no measurable contrast; skip instead of
  // reporting a bogus 1:1 ratio.
  if (!fgRaw || fgRaw.a <= 0) return null;

  // Background color and opacity of the element and every ancestor. `opacity` fades a whole
  // group (text and backgrounds inside it together), so both are applied level by level.
  const TRANSPARENT: RgbaColor = { r: 0, g: 0, b: 0, a: 0 };
  const levels: Array<{ color: RgbaColor; opacity: number }> = [];
  let effectiveOpacity = 1;
  let backdropAlpha = 0;
  let inTopLayer = false;
  let canvasBackground: RgbaColor | null = null;
  for (let cursor: Element | null = el; cursor; cursor = getComposedParent(cursor)) {
    const ancStyle = ctx.getStyle(cursor);
    if (!ancStyle) continue;
    // Ancestors of an open modal dialog or popover do not fade it.
    const opacity = inTopLayer || hasNoBox(ancStyle) ? 1 : readOpacity(ancStyle);
    if (opacity <= 0) return null;
    const rawBackground = readStyleProperty(ancStyle, "background-color");
    const parsedBackground = parseCssColor(rawBackground);
    let color = hasNoBox(ancStyle) ? TRANSPARENT : (parsedBackground ?? TRANSPARENT);
    if (backdropAlpha < 1) {
      // An unknown color space, or a gradient/image that is not backed by an opaque color: the
      // pixels behind the text cannot be derived from CSS colors.
      if (rawBackground && !parsedBackground) return null;
      const bgImage = readStyleProperty(ancStyle, "background-image");
      if (bgImage && bgImage !== "none" && color.a < 1) return null;
    }
    if (cursor === document.body && isBodyBackgroundPropagated(ctx)) {
      // Painted on the page canvas, so the opacity of <body> does not fade it.
      canvasBackground = color;
      color = TRANSPARENT;
    } else if (canvasBackground && cursor === document.documentElement) {
      color = canvasBackground;
    }
    const cursorPosition = readStyleProperty(ancStyle, "position");
    if (cursorPosition === "fixed" || cursorPosition === "absolute") {
      inTopLayer ||= isTopLayerElement(cursor);
    }
    backdropAlpha = (backdropAlpha + color.a * (1 - backdropAlpha)) * opacity;
    effectiveOpacity *= opacity;
    levels.push({ color, opacity });
  }

  const canvas = backdropAlpha < 1 ? resolveCanvasColor(ctx) : WHITE_CANVAS;
  /** The pixel that results from painting `pixel` in the element, rounded to 8-bit channels. */
  const render = (pixel: RgbaColor): { r: number; g: number; b: number } => {
    let current = pixel;
    for (const { color, opacity } of levels) {
      current = compositeOver(current, color);
      current = { ...current, a: current.a * opacity };
    }
    const { r, g, b } = compositeOver(current, canvas);
    return { r: Math.round(r), g: Math.round(g), b: Math.round(b) };
  };
  const bgOpaque = render(TRANSPARENT);
  const fgOpaque = render(fgRaw);

  const fontSizePx = round1(parseFontSizePx(readStyleProperty(style, "font-size")));
  const isLargeText =
    fontSizePx >= 24 ||
    (fontSizePx >= 18.66 && isBoldFontWeight(readStyleProperty(style, "font-weight")));
  const requiredRatio = isLargeText ? 3 : 4.5;

  const rawRatio = contrastRatio(fgOpaque, bgOpaque);
  if (rawRatio >= requiredRatio) return null;

  const flooredRatio = Math.floor(rawRatio * 100) / 100;
  const foregroundColor = rgbToHex(fgOpaque);
  const backgroundColor = rgbToHex(bgOpaque);
  const suggestion = suggestCompliantColor(
    fgOpaque,
    bgOpaque,
    (candidate) => contrastRatio(render({ ...candidate, a: 1 }), bgOpaque),
    requiredRatio,
  );
  const suggestedColor = suggestion.hex;
  const selector = ctx.getSelector(el);
  const reactSource = ctx.getReact(el);

  const issue: ContrastIssue = {
    type: "contrast",
    selector,
    foregroundColor,
    backgroundColor,
    contrastRatio: flooredRatio,
    requiredRatio,
    fontSizePx,
    isLargeText,
    suggestedColor,
    textSample,
    ...(reactSource ? { reactSource } : {}),
    message: `${selector} text contrast is ${flooredRatio.toFixed(2)}:1 (${foregroundColor} on ${backgroundColor}), below WCAG AA ${requiredRatio}:1${isLargeText ? " (large text)" : ""}.`,
    suggestedFix: suggestion.reachable
      ? `Change color on ${selector} from ${foregroundColor} to ${suggestedColor} (meets >= ${requiredRatio}:1 on ${backgroundColor}).`
      : `Raise the opacity of ${selector} or its ancestors (combined opacity is ${Math.round(effectiveOpacity * 100)}%): no text color reaches ${requiredRatio}:1 on ${backgroundColor} at this opacity.`,
  };
  if (includeRefs) {
    attachNonEnumerable(issue, "elementRef", makeElementWeakRef(el));
  }
  return issue;
}

/**
 * Scans `root` for visible text-bearing elements failing WCAG 2.1/2.2 AA contrast ratios
 * (`4.5:1` normal text, `3:1` large text `>= 24px` or `>= 18.66px` bold).
 *
 * Supports `rgb()`, `rgba()`, space-separated `rgb(r g b / a)`, `#rgb`/`#rgba`/`#rrggbb`/`#rrggbbaa`,
 * `transparent`, and CSS Color 4 named colors with ancestor background alpha compositing (falling back
 * to white `#ffffff` canvas when transparent). Skips elements over non-solid `background-image`
 * gradients/images to prevent false positives. Emits a deterministic compliant `suggestedColor` hex fix.
 */
export function findLowContrastElements(
  root?: Element | Document,
  maxDepth: number = DEFAULT_MAX_DEPTH,
): ContrastIssue[] {
  if (!isBrowser()) return [];
  const scanRoot = root ?? document;

  const ctx = createScanContext();
  const issues: ContrastIssue[] = [];

  walkElements(scanRoot, maxDepth, (el) => {
    if (el === document.documentElement || el === document.body) return;
    const style = ctx.getStyle(el);
    if (!style || !isRendered(el, style, ctx)) return;
    const issue = inspectContrastForElement(el, style, ctx, true);
    if (issue) issues.push(issue);
  });

  return issues;
}
