import type { OverflowIssue } from "../../types";
import {
  attachNonEnumerable,
  getComposedParent,
  getLayoutViewport,
  isBrowser,
  makeElementWeakRef,
} from "./dom";
import { getIgnoredSelector } from "./ignore";
import { createScanContext } from "./scan-context";
import { getFixedCaptor, isTopLayerElement, WILL_CHANGE_POSITION_RE } from "./stacking-context";
import {
  hasPaintContainment,
  isBodyOverflowPropagated,
  readOverflowValues,
  readStyleProperty,
} from "./styles";
import type { ScanContext } from "./types";
import { isInvisibleBox, isRendered } from "./visibility";
import { DEFAULT_MAX_DEPTH, walkElements } from "./walk";

const HORIZONTAL_CLIP_VALUES = new Set(["hidden", "clip", "auto", "scroll"]);

const ROOT_CLIP_VALUES = new Set(["hidden", "clip"]);

/**
 * Whether an ancestor cuts the element off inside the viewport. An ancestor only clips boxes whose
 * containing block it is (or contains): a static `overflow: hidden` wrapper does not clip an
 * absolutely positioned child, and nothing but a captor clips a fixed one.
 */
function isClippedByAncestor(
  el: Element,
  position: string,
  viewportWidth: number,
  tolerance: number,
  ctx: ScanContext,
): boolean {
  // Position of the box still looking for its containing block ('' = the parent is enough).
  let pending = position === "fixed" || position === "absolute" ? position : "";
  // An open dialog or popover is laid out against the viewport: no ancestor clips it.
  if (pending && isTopLayerElement(el)) return false;

  for (let ancestor = getComposedParent(el); ancestor; ancestor = getComposedParent(ancestor)) {
    const style = ctx.getStyle(ancestor);
    if (!style) continue;
    const { overflowX } = readOverflowValues(style);
    if (ancestor === document.documentElement) return ROOT_CLIP_VALUES.has(overflowX);

    const ancPos = readStyleProperty(style, "position");
    if (pending) {
      const isContainingBlock =
        (pending === "absolute" &&
          ((ancPos !== "" && ancPos !== "static") ||
            WILL_CHANGE_POSITION_RE.test(readStyleProperty(style, "will-change")))) ||
        getFixedCaptor(ancestor, style) !== null;
      if (isContainingBlock) pending = "";
    }
    // `overflow: hidden` on <body> applies to the viewport, however wide <body> itself is.
    if (
      pending !== "fixed" &&
      ancestor === document.body &&
      ROOT_CLIP_VALUES.has(overflowX) &&
      isBodyOverflowPropagated(ctx)
    ) {
      return true;
    }
    if (!pending) {
      if (HORIZONTAL_CLIP_VALUES.has(overflowX) || hasPaintContainment(ancestor, style)) {
        const ancRect = ctx.getRect(ancestor);
        if (ancRect) {
          const offset = ancPos === "fixed" ? 0 : window.scrollX || 0;
          const ancLeft = ancRect.left + offset;
          const ancRight = ancRect.right + offset;
          if (ancRight <= viewportWidth + tolerance && ancLeft >= -tolerance) return true;
        }
      }
      if (ancPos === "absolute") pending = ancPos;
      if ((ancPos === "absolute" || ancPos === "fixed") && isTopLayerElement(ancestor))
        return false;
    }
  }

  return false;
}

/**
 * A closed drawer parked past either edge (`position: fixed; transform: translateX(100%)`) and
 * everything in it: fixed boxes never make the page scroll, so nothing is visible or broken.
 */
function isParkedFixed(el: Element, viewportWidth: number, ctx: ScanContext): boolean {
  const rect = ctx.getRect(el);
  if (!rect || (rect.left < viewportWidth && rect.right > 0)) return false;
  let insideFixed = false;
  for (let node: Element | null = el; node; node = getComposedParent(node)) {
    const style = ctx.getStyle(node);
    if (!style) continue;
    // Captured: it moves with this ancestor, which may be a fixed drawer itself.
    if (insideFixed && getFixedCaptor(node, style)) insideFixed = false;
    if (readStyleProperty(style, "position") === "fixed") insideFixed = true;
  }
  return insideFixed;
}

const CONTENT_SELECTOR =
  "img, picture, video, canvas, svg, iframe, object, embed, input, button, select, textarea, a[href], slot";

/** An empty box that only paints a background, such as a decorative blob behind a hero. */
function isEmptyDecoration(el: Element): boolean {
  return (
    !el.shadowRoot &&
    !el.textContent?.trim() &&
    !el.matches(CONTENT_SELECTOR) &&
    !el.querySelector(CONTENT_SELECTOR)
  );
}

function inspectOverflowForElement(
  el: Element,
  style: CSSStyleDeclaration,
  viewportWidth: number,
  tolerance: number,
  ctx: ScanContext,
  flaggedOverflows: WeakMap<Element, number>,
  includeRefs: boolean,
): OverflowIssue | null {
  if (viewportWidth <= 0) return null;

  const rect = ctx.getRect(el);
  if (!rect || (rect.width <= 0 && rect.height <= 0)) return null;

  const scrollX = window.scrollX || 0;
  const position = readStyleProperty(style, "position");
  const offset = position === "fixed" ? 0 : scrollX;

  const docLeft = rect.left + offset;
  const docRight = rect.right + offset;

  const rightOverflow = docRight - viewportWidth;
  const leftOverflow = -docLeft;
  const exceedsRight = rightOverflow > tolerance;
  const exceedsLeft = leftOverflow > tolerance;

  if (!exceedsRight && !exceedsLeft) return null;
  // Past the left edge only: a left-to-right document does not scroll there. A box that is parked
  // entirely (`left: -9999px` skip links) or that has no content to cut off is intentional.
  if (!exceedsRight && readStyleProperty(style, "direction") !== "rtl") {
    if (docRight <= 0 || isEmptyDecoration(el)) return null;
  }
  if (isClippedByAncestor(el, position, viewportWidth, tolerance, ctx)) return null;
  if (isParkedFixed(el, viewportWidth, ctx)) return null;

  const overflowPx = Math.round(Math.max(rightOverflow, leftOverflow));

  // Deduplicate ancestor/descendant spam when an already-flagged ancestor accounts for the overflow.
  let anc: Element | null = getComposedParent(el);
  while (anc && anc !== document.documentElement && anc !== document.body) {
    const ancOverflow = flaggedOverflows.get(anc);
    if (ancOverflow !== undefined && overflowPx <= ancOverflow + tolerance) {
      return null;
    }
    anc = getComposedParent(anc);
  }

  flaggedOverflows.set(el, overflowPx);

  const direction: OverflowIssue["direction"] =
    exceedsRight && exceedsLeft ? "both" : exceedsRight ? "right" : "left";

  const selector = ctx.getSelector(el);
  const reactSource = ctx.getReact(el);

  const issue: OverflowIssue = {
    type: "overflow",
    selector,
    overflowPx,
    direction,
    rect: {
      left: Math.round(docLeft),
      right: Math.round(docRight),
      width: Math.round(rect.width),
    },
    viewportWidth,
    ...(reactSource ? { reactSource } : {}),
    message: `${selector} overflows the ${viewportWidth}px viewport by +${overflowPx}px on the ${direction} edge.`,
    suggestedFix: `Constrain width (max-width: 100%, min-width: 0 on flex/grid item) or fix horizontal offset on ${selector}.`,
  };
  if (includeRefs) {
    attachNonEnumerable(issue, "elementRef", makeElementWeakRef(el));
  }
  return issue;
}

interface ContentOverflowCandidate {
  el: Element;
  overflowPx: number;
  direction: "left" | "right";
  /** Document x of the content edge that spills past the viewport (right edge for LTR, left for RTL). */
  contentEdge: number;
  docLeft: number;
  width: number;
}

/** An element excluded from blame (ignored subtree or invisible box) and how far right its content reaches. */
interface ExcludedExtent {
  el: Element;
  right: number;
  hidden: boolean;
}

const SCROLLABLE_CONTENT_TAGS = new Set(["PRE", "CODE", "TABLE", "KBD", "SAMP"]);

/** Upper bound on `kind: 'content'` findings per scan; the rest are counted in `omittedContentOverflows`. */
const MAX_CONTENT_OVERFLOW_ISSUES = 100;

/** Right edge (document x) of an element's border box or of its visible-overflow content, whichever is further. */
function measureRightExtent(el: Element, ctx: ScanContext): number {
  const rect = ctx.getRect(el);
  if (!rect) return 0;
  const scrollX = window.scrollX || 0;
  const style = ctx.getStyle(el);
  const fixed = style ? readStyleProperty(style, "position") === "fixed" : false;
  const docLeft = rect.left + (fixed ? 0 : scrollX);
  let right = docLeft + rect.width;
  const htmlEl = el as HTMLElement;
  const overflowX = style ? readOverflowValues(style).overflowX : "visible";
  const clips = (overflowX && overflowX !== "visible") || (style && hasPaintContainment(el, style));
  if (!clips && typeof htmlEl.scrollWidth === "number") {
    const clientLeft = typeof htmlEl.clientLeft === "number" ? htmlEl.clientLeft : 0;
    right = Math.max(right, docLeft + clientLeft + htmlEl.scrollWidth);
  }
  return right;
}

/**
 * Records an element whose own box fits the viewport but whose `overflow-x: visible` content
 * (long unbreakable words/URLs, `<pre>` lines, fixed-width tables) spills past the viewport and
 * makes the page scroll horizontally. Resolved after the walk so only the innermost culprit is
 * reported (scrollable overflow propagates through every `visible` ancestor). Right-to-left boxes
 * spill to the left; vertical writing modes are skipped (conservative: no false positives).
 */
function collectContentOverflowCandidate(
  el: Element,
  style: CSSStyleDeclaration,
  viewportWidth: number,
  tolerance: number,
  ctx: ScanContext,
  candidates: ContentOverflowCandidate[],
): void {
  if (viewportWidth <= 0) return;
  const { overflowX } = readOverflowValues(style);
  if ((overflowX && overflowX !== "visible") || hasPaintContainment(el, style)) return;
  const htmlEl = el as HTMLElement;
  const scrollWidth = typeof htmlEl.scrollWidth === "number" ? htmlEl.scrollWidth : 0;
  const clientWidth = typeof htmlEl.clientWidth === "number" ? htmlEl.clientWidth : 0;
  if (clientWidth <= 0 || scrollWidth - clientWidth <= tolerance) return;
  const writingMode = readStyleProperty(style, "writing-mode");
  if (writingMode && writingMode !== "horizontal-tb") return;
  const rect = ctx.getRect(el);
  if (!rect) return;
  const position = readStyleProperty(style, "position");
  const scrollX = window.scrollX || 0;
  const docLeft = rect.left + (position === "fixed" ? 0 : scrollX);
  const clientLeft = typeof htmlEl.clientLeft === "number" ? htmlEl.clientLeft : 0;
  const rtl = readStyleProperty(style, "direction") === "rtl";
  let direction: "left" | "right";
  let contentEdge: number;
  let overflowPx: number;
  if (rtl) {
    // RTL content starts at the right padding edge and spills to the left.
    contentEdge = docLeft + clientLeft + clientWidth - scrollWidth;
    overflowPx = Math.round(-contentEdge);
    direction = "left";
  } else {
    contentEdge = docLeft + clientLeft + scrollWidth;
    overflowPx = Math.round(contentEdge - viewportWidth);
    direction = "right";
  }
  if (overflowPx <= tolerance) return;
  if (isClippedByAncestor(el, position, viewportWidth, tolerance, ctx)) return;
  if (isParkedFixed(el, viewportWidth, ctx)) return;
  candidates.push({ el, overflowPx, direction, contentEdge, docLeft, width: rect.width });
}

/** Marks `el` and its composed ancestors (stopping at already-marked nodes: linear overall). */
function markAncestors(el: Element, marked: WeakSet<Element>, includeSelf: boolean): void {
  let node: Element | null = includeSelf ? el : getComposedParent(el);
  while (node && !marked.has(node)) {
    marked.add(node);
    node = getComposedParent(node);
  }
}

/** Records, on every ancestor, the furthest right extent of excluded descendants. */
function markExcludedExtents(excluded: readonly ExcludedExtent[]): WeakMap<Element, number> {
  const extents = new WeakMap<Element, number>();
  for (const entry of excluded) {
    let node: Element | null = getComposedParent(entry.el);
    while (node) {
      const prev = extents.get(node);
      if (prev !== undefined && prev >= entry.right) break;
      extents.set(node, entry.right);
      node = getComposedParent(node);
    }
  }
  return extents;
}

function resolveContentOverflows(
  candidates: ContentOverflowCandidate[],
  boxElements: readonly Element[],
  excluded: readonly ExcludedExtent[],
  viewportWidth: number,
  tolerance: number,
  ctx: ScanContext,
  flaggedOverflows: WeakMap<Element, number>,
  includeRefs: boolean,
): { issues: OverflowIssue[]; omitted: number } {
  const issues: OverflowIssue[] = [];
  if (candidates.length === 0) return { issues, omitted: 0 };

  // Innermost culprit only: a candidate with a candidate or an overflowing box below it is
  // explained by that descendant. Marking ancestors once keeps this O(nodes), not O(C·(C+B)).
  const hasCulpritBelow = new WeakSet<Element>();
  for (const candidate of candidates) markAncestors(candidate.el, hasCulpritBelow, false);
  for (const boxEl of boxElements) markAncestors(boxEl, hasCulpritBelow, false);
  const excludedExtents = markExcludedExtents(excluded);

  const kept: ContentOverflowCandidate[] = [];
  for (const candidate of candidates) {
    const { el } = candidate;
    if (hasCulpritBelow.has(el)) continue;
    // Ignored (`data-layout-scan-ignore` / `ignoreSelectors`) or invisible descendants that reach
    // this far explain the overflow: never blame their ancestor for them.
    if (candidate.direction === "right") {
      const excludedRight = excludedExtents.get(el);
      if (excludedRight !== undefined && excludedRight >= candidate.contentEdge - tolerance)
        continue;
    }
    let anc: Element | null = getComposedParent(el);
    let explainedByAncestor = false;
    while (anc && anc !== document.documentElement && anc !== document.body) {
      const ancOverflow = flaggedOverflows.get(anc);
      if (ancOverflow !== undefined && candidate.overflowPx <= ancOverflow + tolerance) {
        explainedByAncestor = true;
        break;
      }
      anc = getComposedParent(anc);
    }
    if (explainedByAncestor) continue;
    kept.push(candidate);
  }

  kept.sort((a, b) => b.overflowPx - a.overflowPx);
  const omitted = Math.max(0, kept.length - MAX_CONTENT_OVERFLOW_ISSUES);
  for (const candidate of kept.slice(0, MAX_CONTENT_OVERFLOW_ISSUES)) {
    const { el } = candidate;
    flaggedOverflows.set(el, candidate.overflowPx);
    const selector = ctx.getSelector(el);
    const reactSource = ctx.getReact(el);
    const scrollableTag = SCROLLABLE_CONTENT_TAGS.has(el.tagName.toUpperCase());
    const right = candidate.direction === "right";
    const issue: OverflowIssue = {
      type: "overflow",
      kind: "content",
      selector,
      overflowPx: candidate.overflowPx,
      direction: candidate.direction,
      rect: right
        ? {
            left: Math.round(candidate.docLeft),
            right: Math.round(candidate.contentEdge),
            width: Math.round(candidate.width),
          }
        : {
            left: Math.round(candidate.contentEdge),
            right: Math.round(candidate.docLeft + candidate.width),
            width: Math.round(candidate.width),
          },
      viewportWidth,
      ...(reactSource ? { reactSource } : {}),
      message: right
        ? `${selector} fits the ${viewportWidth}px viewport, but its content (long unbreakable text, a code line, or fixed-width content) overflows it by +${candidate.overflowPx}px and makes the page scroll horizontally.`
        : `${selector} fits the ${viewportWidth}px viewport, but its right-to-left content (long unbreakable text, a code line, or fixed-width content) spills past the left edge by +${candidate.overflowPx}px.`,
      suggestedFix: scrollableTag
        ? `Let ${selector} scroll on its own (overflow-x: auto; max-width: 100%) instead of widening the page.`
        : `Allow wrapping inside ${selector} (overflow-wrap: anywhere; or word-break: break-word for long URLs/words), or constrain the fixed-width child (max-width: 100%).`,
    };
    if (includeRefs) {
      attachNonEnumerable(issue, "elementRef", makeElementWeakRef(el));
    }
    issues.push(issue);
  }
  return { issues, omitted };
}

/**
 * Last-resort signal: the document scrolls horizontally but no element was isolated (culprit
 * deeper than `maxDepth`, inside a closed shadow root, or a pseudo-element). Skipped when an
 * ignored subtree (`data-layout-scan-ignore` / `ignoreSelectors`) is itself past the edge.
 */
function inspectDocumentOverflow(
  viewportWidth: number,
  tolerance: number,
  ctx: ScanContext,
  excluded: readonly ExcludedExtent[] = [],
): OverflowIssue | null {
  const root = document.documentElement;
  if (!root || viewportWidth <= 0) return null;
  const scrollWidth = typeof root.scrollWidth === "number" ? root.scrollWidth : 0;
  const overflowPx = Math.round(scrollWidth - viewportWidth);
  if (overflowPx <= tolerance) return null;
  const rootStyle = ctx.getStyle(root);
  if (rootStyle && ROOT_CLIP_VALUES.has(readOverflowValues(rootStyle).overflowX)) return null;
  const bodyStyle = document.body ? ctx.getStyle(document.body) : null;
  if (bodyStyle && ROOT_CLIP_VALUES.has(readOverflowValues(bodyStyle).overflowX)) return null;
  try {
    const ignored = document.querySelectorAll(getIgnoredSelector());
    const scrollX = typeof window.scrollX === "number" ? window.scrollX : 0;
    for (let i = 0; i < ignored.length; i++) {
      const node = ignored[i];
      const r = node ? ctx.getRect(node) : null;
      if (r && r.right + scrollX > viewportWidth + tolerance) return null;
    }
  } catch {
    // ignore selector errors (validated earlier)
  }
  let widestHidden: ExcludedExtent | null = null;
  for (const entry of excluded) {
    if (entry.right <= viewportWidth + tolerance) continue;
    if (!entry.hidden) return null; // an ignored subtree widens the page: intentional
    if (!widestHidden || entry.right > widestHidden.right) widestHidden = entry;
  }
  if (widestHidden) {
    const selector = ctx.getSelector(widestHidden.el);
    const reactSource = ctx.getReact(widestHidden.el);
    const rect = ctx.getRect(widestHidden.el);
    return {
      type: "overflow",
      kind: "document",
      selector,
      overflowPx,
      direction: "right",
      rect: {
        left: Math.round(rect ? rect.left : 0),
        right: Math.round(widestHidden.right),
        width: Math.round(rect ? rect.width : 0),
      },
      viewportWidth,
      ...(reactSource ? { reactSource } : {}),
      message: `The page scrolls horizontally (document is ${scrollWidth}px wide in a ${viewportWidth}px viewport) because the invisible element ${selector} (visibility: hidden, opacity: 0 or clipped) still extends to ${Math.round(widestHidden.right)}px.`,
      suggestedFix: `Remove ${selector} from layout while hidden (display: none), or keep it inside the viewport (e.g. open submenus to the left near the edge), or clip it with overflow-x: clip on its positioned ancestor.`,
    };
  }
  return {
    type: "overflow",
    kind: "document",
    selector: "html",
    overflowPx,
    direction: "right",
    rect: { left: 0, right: scrollWidth, width: scrollWidth },
    viewportWidth,
    message: `The page scrolls horizontally (document is ${scrollWidth}px wide in a ${viewportWidth}px viewport), but no single overflowing element was isolated (it may be deeper than maxDepth, in a closed shadow root, or a ::before/::after box).`,
    suggestedFix:
      "Find the widest element in DevTools (e.g. temporarily add `* { outline: 1px solid red }`) and constrain it (max-width: 100%, min-width: 0, overflow-wrap: anywhere); do not hide the overflow on html/body.",
  };
}

/** Collects the horizontal overflow findings of one walk over the page. */
export interface OverflowCollector {
  /** Notes boxes that are invisible but still widen the page; call it for every visited element. */
  noteInvisible: (el: Element, style: CSSStyleDeclaration) => void;
  /** Notes an ignored subtree (never blamed, but it can explain the overflow of an ancestor). */
  noteIgnored: (el: Element) => void;
  /** Checks one visible element. */
  inspect: (el: Element, style: CSSStyleDeclaration) => void;
  /** Findings of the whole walk, with the content overflows that need every element first. */
  finish: (isWholeDocument: boolean) => { issues: OverflowIssue[]; omitted: number };
}

export function createOverflowCollector(
  viewportWidth: number,
  tolerance: number,
  ctx: ScanContext,
  includeRefs: boolean,
): OverflowCollector {
  const issues: OverflowIssue[] = [];
  const flaggedOverflows = new WeakMap<Element, number>();
  const candidates: ContentOverflowCandidate[] = [];
  const boxElements: Element[] = [];
  const excluded: ExcludedExtent[] = [];
  const recordExcluded = (el: Element, hidden: boolean): void => {
    if (viewportWidth <= 0) return;
    const right = measureRightExtent(el, ctx);
    if (right > viewportWidth + tolerance) excluded.push({ el, right, hidden });
  };

  return {
    noteInvisible(el, style) {
      if (isInvisibleBox(el, style, ctx)) recordExcluded(el, true);
    },
    noteIgnored(el) {
      recordExcluded(el, false);
    },
    inspect(el, style) {
      const issue = inspectOverflowForElement(
        el,
        style,
        viewportWidth,
        tolerance,
        ctx,
        flaggedOverflows,
        includeRefs,
      );
      if (issue) {
        issues.push(issue);
        boxElements.push(el);
      } else {
        collectContentOverflowCandidate(el, style, viewportWidth, tolerance, ctx, candidates);
      }
    },
    finish(isWholeDocument) {
      const content = resolveContentOverflows(
        candidates,
        boxElements,
        excluded,
        viewportWidth,
        tolerance,
        ctx,
        flaggedOverflows,
        includeRefs,
      );
      issues.push(...content.issues);
      if (issues.length === 0 && isWholeDocument) {
        const documentIssue = inspectDocumentOverflow(viewportWidth, tolerance, ctx, excluded);
        if (documentIssue) issues.push(documentIssue);
      }
      return { issues, omitted: content.omitted };
    },
  };
}

/**
 * Scans `root` for visible elements overflowing the layout viewport horizontally
 * (accounting for `window.scrollX`), excluding descendants clipped by an ancestor
 * or `<html>` (`overflow-x: hidden | clip`), and deduplicating ancestor/descendant spam.
 */
export function findOverflowElements(
  root?: Element | Document,
  tolerance = 1,
  maxDepth: number = DEFAULT_MAX_DEPTH,
): OverflowIssue[] {
  if (!isBrowser()) return [];
  const scanRoot = root ?? document;
  const { width: viewportWidth } = getLayoutViewport();
  if (viewportWidth <= 0) return [];

  const ctx = createScanContext();
  const collector = createOverflowCollector(viewportWidth, tolerance, ctx, true);
  walkElements(
    scanRoot,
    maxDepth,
    (el) => {
      if (el === document.documentElement || el === document.body) return;
      const style = ctx.getStyle(el);
      if (!style) return;
      collector.noteInvisible(el, style);
      if (isRendered(el, style, ctx)) collector.inspect(el, style);
    },
    collector.noteIgnored,
  );
  return collector.finish(scanRoot === document).issues;
}
