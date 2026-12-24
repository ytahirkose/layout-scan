import type { StackingContextInfo, StackingIssue } from "../../types";
import { attachNonEnumerable, getComposedParent, isBrowser, makeElementWeakRef } from "./dom";
import { isIgnoredElement } from "./ignore";
import { createScanContext } from "./scan-context";
import {
  buildStackingFix,
  describeTrap,
  diagnoseStackingContextDetailed,
  getCachedStackingReason,
  isExemptRootIsolation,
  isTopLayerElement,
  parseNumericZIndex,
} from "./stacking-context";
import { hasNoBox, isFlexOrGridItem, readOpacity, readStyleProperty } from "./styles";
import type { ScanContext } from "./types";
import { isRendered } from "./visibility";
import { DEFAULT_MAX_DEPTH, walkElements } from "./walk";

function rectsOverlap(a: DOMRect | null, b: DOMRect | null): boolean {
  // Unknown geometry is treated as overlapping (conservative: keep the finding).
  if (!a || !b) return true;
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function getEffectiveZIndex(
  el: Element,
  style: CSSStyleDeclaration | null,
  ctx: ScanContext,
): number {
  if (!style) return 0;
  const numeric = parseNumericZIndex(readStyleProperty(style, "z-index"));
  if (numeric === null) return 0;
  const position = readStyleProperty(style, "position");
  if (position && position !== "static") return numeric;
  return isFlexOrGridItem(el, ctx) ? numeric : 0;
}

/** An element painted on its own z-index layer inside one stacking context. */
interface StackingParticipant {
  el: Element;
  zIndex: number;
  rect: DOMRect | null;
  /** Innermost exempt root wrapper (`#root { isolation: isolate }`) around it, if any. */
  exemptWrapper: Element | null;
}

const participantsCache = new WeakMap<ScanContext, WeakMap<Element, StackingParticipant[]>>();

/**
 * Visible elements that participate directly in the stacking context of `contextEl`, in tree
 * order. Descendants of a nested stacking context are painted atomically with it and are left
 * out, so all lists of one scan together hold each element at most once (linear, cached).
 */
function getStackingParticipants(contextEl: Element, ctx: ScanContext): StackingParticipant[] {
  let cache = participantsCache.get(ctx);
  if (!cache) {
    cache = new WeakMap();
    participantsCache.set(ctx, cache);
  }
  const known = cache.get(contextEl);
  if (known) return known;

  const participants: StackingParticipant[] = [];
  cache.set(contextEl, participants);
  const stack: Array<{ el: Element; exemptWrapper: Element | null }> = [];
  const pushChildren = (el: Element, exemptWrapper: Element | null): void => {
    const shadow = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
    for (const list of shadow?.children ? [el.children, shadow.children] : [el.children]) {
      for (let i = list.length - 1; i >= 0; i--) {
        const child = list[i];
        if (child) stack.push({ el: child, exemptWrapper });
      }
    }
  };

  pushChildren(contextEl, null);
  for (let item = stack.pop(); item; item = stack.pop()) {
    const { el, exemptWrapper } = item;
    if (isIgnoredElement(el)) continue;
    const style = ctx.getStyle(el);
    if (!style || readStyleProperty(style, "display") === "none") continue;
    // Invisible with everything in it: a closed overlay kept at `opacity: 0` covers nothing.
    if (readOpacity(style) <= 0 && !hasNoBox(style)) continue;
    const trigger = getCachedStackingReason(el, ctx);
    const position = readStyleProperty(style, "position");
    const isPositioned = position !== "" && position !== "static" && !hasNoBox(style);
    // Above the page with or without a trap.
    if (isPositioned && isTopLayerElement(el)) continue;
    if ((trigger || isPositioned) && isRendered(el, style, ctx)) {
      participants.push({
        el,
        zIndex: getEffectiveZIndex(el, style, ctx),
        rect: ctx.getRect(el),
        exemptWrapper,
      });
    }
    if (!trigger) pushChildren(el, exemptWrapper);
    else if (isExemptRootIsolation(el, trigger)) pushChildren(el, el);
  }
  return participants;
}

/**
 * Looks for a visible element that participates in the same stacking context as `trapEl`
 * (the context enclosing the trap), paints ABOVE `trapEl` (higher effective z-index, or equal
 * z-index later in tree order), and overlaps `targetEl`. Such an element covers `targetEl` no
 * matter how large `targetEl`'s own z-index is, which is the user-visible symptom of a trap.
 * Only elements with a z-index below `maxZIndex` count.
 */
function findStackingCompetitor(
  targetEl: Element,
  trapEl: Element,
  outerEl: Element | null,
  maxZIndex: number,
  ctx: ScanContext,
): Element | null {
  const searchRoot = outerEl ?? document.documentElement;
  const trapZ = getEffectiveZIndex(trapEl, ctx.getStyle(trapEl), ctx);
  const targetRect = ctx.getRect(targetEl);
  const trapAncestors = new Set<Element>();
  for (let a = getComposedParent(trapEl); a; a = getComposedParent(a)) {
    trapAncestors.add(a);
    if (a === searchRoot) break;
  }

  for (const { el, zIndex, rect, exemptWrapper } of getStackingParticipants(searchRoot, ctx)) {
    if (zIndex < trapZ || zIndex >= maxZIndex) continue;
    if (el === trapEl || !rectsOverlap(rect, targetRect) || trapAncestors.has(el)) continue;
    // Inside a root wrapper that does not contain the trap: painted with that wrapper.
    if (exemptWrapper && !trapAncestors.has(exemptWrapper)) continue;
    if (zIndex > trapZ) return el;
    const docPos =
      typeof trapEl.compareDocumentPosition === "function" ? trapEl.compareDocumentPosition(el) : 0;
    // Bit 1 = DOCUMENT_POSITION_DISCONNECTED (e.g. across shadow trees); only trust bit 4 (FOLLOWING) when connected.
    if ((docPos & 1) === 0 && (docPos & 4) !== 0) return el;
  }
  return null;
}

export function inspectStackingForElement(
  el: Element,
  style: CSSStyleDeclaration,
  minZIndexThreshold: number,
  ctx: ScanContext,
  includeRefs: boolean,
): StackingIssue | null {
  if (hasNoBox(style) || isTopLayerElement(el)) return null;

  const position = readStyleProperty(style, "position");
  const isFixed = position === "fixed";
  const zIndexRaw = readStyleProperty(style, "z-index") || "auto";
  const numericZIndex = parseNumericZIndex(zIndexRaw);
  const participatesInStacking =
    (position !== "" && position !== "static") || isFlexOrGridItem(el, ctx);

  const meetsZThreshold =
    participatesInStacking && numericZIndex !== null && numericZIndex >= minZIndexThreshold;

  if (!isFixed && !meetsZThreshold) return null;

  const detailed = diagnoseStackingContextDetailed(el, ctx);
  const {
    diagnosis,
    trappedByElement,
    fixedCaptor,
    chainElements = [],
    topLayerRoot = null,
  } = detailed;

  // Always report position: fixed captured by transform/filter/backdrop-filter/perspective/contain/will-change.
  if (isFixed && fixedCaptor) {
    const trap =
      meetsZThreshold &&
      diagnosis.trappedBy &&
      (diagnosis.trappedBy.numericZIndex === null ||
        diagnosis.trappedBy.numericZIndex < (numericZIndex ?? 0))
        ? diagnosis.trappedBy
        : fixedCaptor.info;
    const trapEl = trap === diagnosis.trappedBy ? trappedByElement : fixedCaptor.element;

    const isCaptorTrap = trapEl === fixedCaptor.element;
    const shown = isCaptorTrap ? fixedCaptor.info : trap;
    const message = isCaptorTrap
      ? `${diagnosis.elementSelector} (position: fixed, z-index: ${zIndexRaw}) is captured inside ${shown.selector} (${shown.property}: ${shown.value}), breaking viewport fixed positioning.`
      : `${diagnosis.rootCause} Also captured by ${fixedCaptor.info.selector} (${fixedCaptor.info.property}: ${fixedCaptor.info.value}).`;

    const issue: StackingIssue = {
      type: "stacking",
      severity: "high",
      selector: diagnosis.elementSelector,
      zIndex: numericZIndex ?? 0,
      trappedBySelector: shown.selector,
      trappedByReason: shown.reason,
      trappedByProperty: shown.property,
      trappedByValue: shown.value,
      trappedByZIndex: shown.zIndex,
      stackingChain: diagnosis.stackingChain,
      ...(diagnosis.reactSource ? { reactSource: diagnosis.reactSource } : {}),
      ...(trap.reactSource ? { trappedByReactSource: trap.reactSource } : {}),
      message,
      suggestedFix: buildStackingFix(fixedCaptor.info, zIndexRaw, true),
    };
    if (includeRefs) {
      attachNonEnumerable(issue, "elementRef", makeElementWeakRef(el));
      attachNonEnumerable(issue, "trappedByElementRef", makeElementWeakRef(trapEl));
    }
    return issue;
  }

  if (!meetsZThreshold || numericZIndex === null) return null;

  // Every enclosing stacking context can lose to content outside it, not only the innermost one:
  // blame the first context that does. Only then is the trap a visible bug.
  const chain = diagnosis.stackingChain;
  const isUnexpectedTrap = (info: StackingContextInfo): boolean =>
    info.numericZIndex === null || info.numericZIndex < numericZIndex;
  let trapIndex = 0;
  let competitor: Element | null = null;
  for (let i = 0; i < chain.length && !competitor; i++) {
    const info = chain[i];
    const contextEl = chainElements[i];
    if (!info || !contextEl || contextEl === topLayerRoot || !isUnexpectedTrap(info)) continue;
    competitor = findStackingCompetitor(
      el,
      contextEl,
      chainElements[i + 1] ?? topLayerRoot,
      // Outer contexts: a competitor with a higher z-index than this element would cover it
      // without any trap too (a modal above a badge), so it is no evidence of one.
      i === 0 ? Number.POSITIVE_INFINITY : numericZIndex,
      ctx,
    );
    if (competitor) trapIndex = i;
  }

  const trap = chain[trapIndex];
  const trapElement = chainElements[trapIndex] ?? null;
  if (!trap || trapElement === topLayerRoot || !isUnexpectedTrap(trap)) return null;
  const rootCause =
    trapIndex === 0
      ? diagnosis.rootCause
      : describeTrap(diagnosis.elementSelector, zIndexRaw, trap);
  const suggestedFix =
    trapIndex === 0 ? diagnosis.suggestedFix : buildStackingFix(trap, zIndexRaw, false);
  const isLatent = competitor === null;
  const competitorSelector = competitor ? ctx.getSelector(competitor) : undefined;

  const issue: StackingIssue = {
    type: "stacking",
    severity: isLatent ? "low" : "medium",
    ...(competitorSelector ? { competitorSelector } : {}),
    selector: diagnosis.elementSelector,
    zIndex: numericZIndex,
    trappedBySelector: trap.selector,
    trappedByReason: trap.reason,
    trappedByProperty: trap.property,
    trappedByValue: trap.value,
    trappedByZIndex: trap.zIndex,
    stackingChain: diagnosis.stackingChain,
    ...(diagnosis.reactSource ? { reactSource: diagnosis.reactSource } : {}),
    ...(trap.reactSource ? { trappedByReactSource: trap.reactSource } : {}),
    message: isLatent
      ? `${rootCause} (Latent: no overlapping element outside ${trap.selector} currently paints above it.)`
      : competitorSelector
        ? `${rootCause} It is painted beneath ${competitorSelector}.`
        : rootCause,
    suggestedFix,
  };
  if (includeRefs) {
    attachNonEnumerable(issue, "elementRef", makeElementWeakRef(el));
    attachNonEnumerable(issue, "trappedByElementRef", makeElementWeakRef(trapElement));
  }
  return issue;
}

/**
 * Scans `root` for elements with high `z-index` (`>= minZIndexThreshold`, default `50`)
 * or `position: fixed` elements captured inside `transform`/`filter`/`backdrop-filter`/`perspective`/`contain`/`will-change`
 * ancestors, exempting `:modal`/`:popover-open` top-layer elements and root `isolation: isolate` wrappers.
 */
export function findTrappedZIndexElements(
  root?: Element | Document,
  maxDepth: number = DEFAULT_MAX_DEPTH,
  minZIndexThreshold = 50,
): StackingIssue[] {
  if (!isBrowser()) return [];
  const scanRoot = root ?? document;

  const ctx = createScanContext();
  const issues: StackingIssue[] = [];

  walkElements(scanRoot, maxDepth, (el) => {
    if (el === document.documentElement || el === document.body) return;
    const style = ctx.getStyle(el);
    if (!style || !isRendered(el, style, ctx)) return;
    const issue = inspectStackingForElement(el, style, minZIndexThreshold, ctx, true);
    if (issue) issues.push(issue);
  });

  return issues;
}
