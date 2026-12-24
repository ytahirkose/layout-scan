import type { StackingContextInfo, StackingDiagnosis } from "../../types";
import { getComposedParent } from "./dom";
import { createScanContext } from "./scan-context";
import {
  CONTENT_VISIBILITY_CONTAINED,
  getBoxParentStyle,
  hasNoBox,
  ignoresContainment,
  isFlexOrGrid,
  isNonReplacedInline,
  readStyleProperty,
} from "./styles";
import type { ScanContext } from "./types";

export interface StackingTrigger {
  reason: string;
  property: string;
  value: string;
}

export interface DetailedStackingDiagnosis {
  diagnosis: StackingDiagnosis;
  trappedByElement: Element | null;
  fixedCaptor: { info: StackingContextInfo; element: Element } | null;
  /** Elements of `diagnosis.stackingChain`, innermost first. */
  chainElements?: Element[];
  /** Top-layer ancestor (open modal dialog or popover) at which the chain ends. */
  topLayerRoot?: Element | null;
}

const NON_NONE_STACKING_PROPS: Array<{
  props: string[];
  displayProp: string;
  reason: string;
}> = [
  {
    props: ["transform"],
    displayProp: "transform",
    reason: "transform creates a stacking context",
  },
  {
    props: ["translate"],
    displayProp: "translate",
    reason: "CSS translate creates a stacking context",
  },
  { props: ["scale"], displayProp: "scale", reason: "CSS scale creates a stacking context" },
  { props: ["rotate"], displayProp: "rotate", reason: "CSS rotate creates a stacking context" },
  { props: ["filter"], displayProp: "filter", reason: "filter creates a stacking context" },
  {
    props: ["backdrop-filter", "-webkit-backdrop-filter"],
    displayProp: "backdrop-filter",
    reason: "backdrop-filter creates a stacking context",
  },
  {
    props: ["perspective"],
    displayProp: "perspective",
    reason: "perspective creates a stacking context",
  },
  {
    props: ["clip-path"],
    displayProp: "clip-path",
    reason: "clip-path creates a stacking context",
  },
  {
    props: ["mask", "mask-image", "-webkit-mask", "-webkit-mask-image"],
    displayProp: "mask",
    reason: "mask creates a stacking context",
  },
  {
    props: ["view-transition-name"],
    displayProp: "view-transition-name",
    reason: "view-transition-name creates a stacking context",
  },
  {
    props: ["offset-path"],
    displayProp: "offset-path",
    reason: "offset-path creates a stacking context",
  },
];

/** These do not apply to non-replaced inline boxes (`<span style="transform: ...">` does nothing). */
const TRANSFORM_PROPS = new Set([
  "transform",
  "translate",
  "scale",
  "rotate",
  "perspective",
  "offset-path",
]);

const FIXED_CAPTOR_PROPS = new Set([
  "transform",
  "translate",
  "scale",
  "rotate",
  "filter",
  "backdrop-filter",
  "perspective",
  "contain",
  "will-change",
  "offset-path",
  "content-visibility",
  "transform-style",
]);

const ROOT_ISOLATION_SELECTOR =
  "#__next, #root, #app, [data-radix-portal], [data-overlay-container]";

const CONTAIN_STACKING_RE = /\b(layout|paint|strict|content)\b/i;

const WILL_CHANGE_STACKING_RE =
  /(?:^|[\s,])(?:-webkit-)?(transform|transform-style|opacity|filter|backdrop-filter|z-index|position|perspective|clip-path|mask|mask-image|mix-blend-mode|isolation|translate|scale|rotate|offset-path|contain)(?=[\s,]|$)/i;

export const WILL_CHANGE_POSITION_RE: RegExp = /(?:^|[\s,])position(?=[\s,]|$)/i;

/** `will-change` values that make an element the containing block of fixed descendants. */
const WILL_CHANGE_CAPTOR_RE =
  /(?:^|[\s,])(?:-webkit-)?(transform|transform-style|translate|scale|rotate|perspective|offset-path|filter|backdrop-filter|contain)(?=[\s,]|$)/i;

/** The subset that also works on non-replaced inline boxes. */
const WILL_CHANGE_INLINE_CAPTOR_RE = /(?:^|[\s,])(?:-webkit-)?(filter|backdrop-filter)(?=[\s,]|$)/i;

/**
 * Parses a computed `z-index` string into an integer if explicit, or `null` for `'auto'` / unset.
 */
export function parseNumericZIndex(zIndexValue: string | undefined | null): number | null {
  if (!zIndexValue) return null;
  const trimmed = zIndexValue.trim();
  if (!trimmed || trimmed === "auto") return null;
  const num = Number(trimmed);
  return Number.isInteger(num) ? num : null;
}

export function isTopLayerElement(el: Element): boolean {
  if (typeof el.matches !== "function") return false;
  for (const pseudo of [":modal", ":popover-open"]) {
    try {
      if (el.matches(pseudo)) return true;
    } catch {
      // Ignore unsupported pseudo-selectors in older DOM engines
    }
  }
  return false;
}

function matchesRootIsolationSelector(el: Element): boolean {
  if (typeof el.matches !== "function") return false;
  try {
    return el.matches(ROOT_ISOLATION_SELECTOR);
  } catch {
    return false;
  }
}

/**
 * Determines whether an element creates a W3C CSS stacking context and returns the triggering property.
 */
export function getStackingContextReason(
  el: Element,
  style: CSSStyleDeclaration,
  parentStyle?: CSSStyleDeclaration | null,
): StackingTrigger | null {
  if (typeof document !== "undefined" && el === document.documentElement) {
    return {
      reason: "root document element",
      property: "root",
      value: "html",
    };
  }

  if (hasNoBox(style)) return null;

  const position = readStyleProperty(style, "position");
  const zIndex = readStyleProperty(style, "z-index") || "auto";
  const numericZIndex = parseNumericZIndex(zIndex);

  if (position === "fixed") {
    return {
      reason: "position: fixed creates a stacking context",
      property: "position",
      value: "fixed",
    };
  }

  if (position === "sticky") {
    return {
      reason: "position: sticky creates a stacking context",
      property: "position",
      value: "sticky",
    };
  }

  if (position && position !== "static" && numericZIndex !== null) {
    return {
      reason: `positioned element with z-index: ${zIndex}`,
      property: "z-index",
      value: zIndex,
    };
  }

  if (numericZIndex !== null && isFlexOrGrid(parentStyle)) {
    return {
      reason: `flex/grid child with z-index: ${zIndex}`,
      property: "z-index",
      value: zIndex,
    };
  }

  const opacityRaw = readStyleProperty(style, "opacity");
  if (opacityRaw !== "") {
    const opacity = opacityRaw.endsWith("%")
      ? Number.parseFloat(opacityRaw) / 100
      : Number.parseFloat(opacityRaw);
    if (!Number.isNaN(opacity) && opacity < 1) {
      return {
        reason: `opacity: ${opacityRaw} (< 1) creates a stacking context`,
        property: "opacity",
        value: opacityRaw,
      };
    }
  }

  const skipTransforms = isNonReplacedInline(el, style);
  for (const rule of NON_NONE_STACKING_PROPS) {
    if (skipTransforms && TRANSFORM_PROPS.has(rule.displayProp)) continue;
    for (const prop of rule.props) {
      const value = readStyleProperty(style, prop);
      if (value && value !== "none") {
        return {
          reason: rule.reason,
          property: rule.displayProp,
          value,
        };
      }
    }
  }

  const mixBlendMode = readStyleProperty(style, "mix-blend-mode");
  if (mixBlendMode && mixBlendMode !== "normal") {
    return {
      reason: `mix-blend-mode: ${mixBlendMode} creates a stacking context`,
      property: "mix-blend-mode",
      value: mixBlendMode,
    };
  }

  const skipContainment = ignoresContainment(el, style);
  const contain = readStyleProperty(style, "contain");
  if (!skipContainment && CONTAIN_STACKING_RE.test(contain)) {
    return {
      reason: `contain: ${contain} creates a stacking context`,
      property: "contain",
      value: contain,
    };
  }

  // Paint containment (computed `contain` stays `none`).
  const contentVisibility = readStyleProperty(style, "content-visibility");
  if (!skipContainment && CONTENT_VISIBILITY_CONTAINED.has(contentVisibility)) {
    return {
      reason: `content-visibility: ${contentVisibility} creates a stacking context`,
      property: "content-visibility",
      value: contentVisibility,
    };
  }

  const willChange = readStyleProperty(style, "will-change");
  if (willChange && willChange !== "auto" && WILL_CHANGE_STACKING_RE.test(willChange)) {
    return {
      reason: `will-change: ${willChange} creates a stacking context`,
      property: "will-change",
      value: willChange,
    };
  }

  const transformStyle = readStyleProperty(style, "transform-style");
  if (transformStyle === "preserve-3d") {
    return {
      reason: "transform-style: preserve-3d creates a stacking context",
      property: "transform-style",
      value: "preserve-3d",
    };
  }

  // Checked last so root wrappers with ONLY `isolation: isolate` are cleanly identifiable.
  const isolation = readStyleProperty(style, "isolation");
  if (isolation === "isolate") {
    return {
      reason: "isolation: isolate creates a stacking context",
      property: "isolation",
      value: "isolate",
    };
  }

  return null;
}

const stackingReasonCache = new WeakMap<ScanContext, WeakMap<Element, StackingTrigger | null>>();

/** `getStackingContextReason` for a scan: reads about 30 properties, so it runs once per element. */
export function getCachedStackingReason(el: Element, ctx: ScanContext): StackingTrigger | null {
  let cache = stackingReasonCache.get(ctx);
  if (!cache) {
    cache = new WeakMap();
    stackingReasonCache.set(ctx, cache);
  }
  const known = cache.get(el);
  if (known !== undefined) return known;
  const style = ctx.getStyle(el);
  const trigger = style ? getStackingContextReason(el, style, getBoxParentStyle(el, ctx)) : null;
  cache.set(el, trigger);
  return trigger;
}

export function isExemptRootIsolation(el: Element, trigger: StackingTrigger): boolean {
  return trigger.property === "isolation" && matchesRootIsolationSelector(el);
}

/** The property that makes an element the containing block of its `position: fixed` descendants. */
export function getFixedCaptor(
  el: Element,
  style: CSSStyleDeclaration,
): { property: string; value: string; reason: string } | null {
  if (hasNoBox(style)) return null;
  const skipTransforms = isNonReplacedInline(el, style);
  for (const rule of NON_NONE_STACKING_PROPS) {
    if (!FIXED_CAPTOR_PROPS.has(rule.displayProp)) continue;
    if (skipTransforms && TRANSFORM_PROPS.has(rule.displayProp)) continue;
    for (const prop of rule.props) {
      const value = readStyleProperty(style, prop);
      if (value && value !== "none") {
        return { property: rule.displayProp, value, reason: rule.reason };
      }
    }
  }
  const skipContainment = ignoresContainment(el, style);
  const contain = readStyleProperty(style, "contain");
  if (!skipContainment && CONTAIN_STACKING_RE.test(contain)) {
    return {
      property: "contain",
      value: contain,
      reason: `contain: ${contain} creates a stacking context`,
    };
  }
  const contentVisibility = readStyleProperty(style, "content-visibility");
  if (!skipContainment && CONTENT_VISIBILITY_CONTAINED.has(contentVisibility)) {
    return {
      property: "content-visibility",
      value: contentVisibility,
      reason: `content-visibility: ${contentVisibility} creates a stacking context`,
    };
  }
  if (!skipTransforms && readStyleProperty(style, "transform-style") === "preserve-3d") {
    return {
      property: "transform-style",
      value: "preserve-3d",
      reason: "transform-style: preserve-3d creates a stacking context",
    };
  }
  const willChange = readStyleProperty(style, "will-change");
  if ((skipTransforms ? WILL_CHANGE_INLINE_CAPTOR_RE : WILL_CHANGE_CAPTOR_RE).test(willChange)) {
    return {
      property: "will-change",
      value: willChange,
      reason: `will-change: ${willChange} creates a stacking context`,
    };
  }
  return null;
}

export function buildStackingFix(
  trappedBy: StackingContextInfo,
  elementZIndex: string,
  isFixed: boolean,
): string {
  if (isFixed && FIXED_CAPTOR_PROPS.has(trappedBy.property)) {
    return `Portal this fixed element to document.body, or remove ${trappedBy.property}: ${trappedBy.value} from ${trappedBy.selector} (which captures fixed positioning).`;
  }

  if (trappedBy.property === "z-index") {
    return `Raise z-index on ${trappedBy.selector} (currently ${trappedBy.zIndex}) above competing siblings, remove its z-index, or portal this element out of ${trappedBy.selector}.`;
  }

  return `Move/remove ${trappedBy.property}: ${trappedBy.value} on ${trappedBy.selector} (e.g. onto a leaf wrapper or ::before) or portal this z-index: ${elementZIndex} element outside ${trappedBy.selector}.`;
}

export function describeTrap(selector: string, zIndex: string, trap: StackingContextInfo): string {
  return trap.numericZIndex === null
    ? `${selector} (z-index: ${zIndex}) is trapped inside ${trap.selector} because ${trap.property}: ${trap.value} establishes a new stacking context at z-index: auto.`
    : `${selector} (z-index: ${zIndex}) is scoped inside ${trap.selector} (z-index: ${trap.zIndex}) and cannot stack above siblings outside ${trap.selector}.`;
}

/**
 * `diagnoseStackingContext` plus direct Element references for the HUD's dual highlighting.
 */
export function diagnoseStackingContextDetailed(
  el: Element,
  ctx?: ScanContext,
): DetailedStackingDiagnosis {
  const scanCtx = ctx ?? createScanContext();
  const elementSelector = scanCtx.getSelector(el);
  const reactSource = scanCtx.getReact(el);
  const style = scanCtx.getStyle(el);
  const zIndex = style ? readStyleProperty(style, "z-index") || "auto" : "auto";
  const numericZIndex = parseNumericZIndex(zIndex);
  const isFixed = style ? readStyleProperty(style, "position") === "fixed" : false;

  if (isTopLayerElement(el)) {
    return {
      diagnosis: {
        elementSelector,
        zIndex,
        numericZIndex,
        ...(reactSource ? { reactSource } : {}),
        stackingChain: [],
        trappedBy: null,
        rootCause: `${elementSelector} renders in the native CSS Top Layer (:modal / :popover-open), bypassing all ancestor stacking contexts.`,
        suggestedFix: "No stacking context trap detected (Top Layer).",
      },
      trappedByElement: null,
      fixedCaptor: null,
    };
  }

  const stackingChain: StackingContextInfo[] = [];
  const chainElements: Element[] = [];
  let fixedCaptor: { info: StackingContextInfo; element: Element } | null = null;
  let topLayerRoot: Element | null = null;
  let cursor: Element | null = getComposedParent(el);

  while (cursor && cursor !== document.documentElement) {
    const ancStyle = scanCtx.getStyle(cursor);
    if (ancStyle) {
      if (isTopLayerElement(cursor)) topLayerRoot = cursor;
      const trigger = getCachedStackingReason(cursor, scanCtx);
      if (trigger) {
        // An open dialog or popover is painted above everything outside it, so it traps nothing;
        // it only matters when its own transform/filter captures a fixed child.
        const isTrap = !topLayerRoot || (!fixedCaptor && getFixedCaptor(cursor, ancStyle) !== null);
        if (isTrap && !isExemptRootIsolation(cursor, trigger)) {
          const ancZ = readStyleProperty(ancStyle, "z-index") || "auto";
          const ancReactSource = scanCtx.getReact(cursor);
          const info: StackingContextInfo = {
            selector: scanCtx.getSelector(cursor),
            tagName: cursor.tagName.toLowerCase(),
            zIndex: ancZ,
            numericZIndex: parseNumericZIndex(ancZ),
            reason: trigger.reason,
            property: trigger.property,
            value: trigger.value,
            ...(ancReactSource ? { reactSource: ancReactSource } : {}),
          };
          stackingChain.push(info);
          chainElements.push(cursor);
          if (!fixedCaptor) {
            // Looked up separately: `trigger` is only the first reason (e.g. `position: sticky`
            // on a header whose `backdrop-filter` captures the fixed child)
            const captor = getFixedCaptor(cursor, ancStyle);
            if (captor) fixedCaptor = { info: { ...info, ...captor }, element: cursor };
          }
        }
      }
    }
    if (topLayerRoot) break;
    cursor = getComposedParent(cursor);
  }

  const trappedBy = stackingChain[0] ?? null;
  const trappedByElement = chainElements[0] ?? null;

  if (!trappedBy) {
    return {
      diagnosis: {
        elementSelector,
        zIndex,
        numericZIndex,
        ...(reactSource ? { reactSource } : {}),
        stackingChain,
        trappedBy: null,
        rootCause: `${elementSelector} participates directly in the root stacking context (untrapped).`,
        suggestedFix: "No stacking context trap detected.",
      },
      trappedByElement: null,
      fixedCaptor: null,
    };
  }

  const rootCause = describeTrap(elementSelector, zIndex, trappedBy);

  return {
    diagnosis: {
      elementSelector,
      zIndex,
      numericZIndex,
      ...(reactSource ? { reactSource } : {}),
      stackingChain,
      trappedBy,
      rootCause,
      suggestedFix: buildStackingFix(trappedBy, zIndex, isFixed),
    },
    trappedByElement,
    fixedCaptor,
    chainElements,
    topLayerRoot,
  };
}

/**
 * Inspects an element's ancestor chain to identify every stacking context wrapping it
 * and determines which ancestor (if any) traps its `z-index`.
 */
export function diagnoseStackingContext(el: Element): StackingDiagnosis {
  return diagnoseStackingContextDetailed(el).diagnosis;
}
