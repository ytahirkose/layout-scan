import {
  layoutEngine,
  type DetailedStackingDiagnosis,
  type StackingTrigger,
} from '../core/engine';
import type { StackingDiagnosis, StackingIssue } from '../types';

export type { DetailedStackingDiagnosis, StackingTrigger };

/**
 * Parses a computed `z-index` string into an integer if explicit, or `null` for `'auto'` / unset.
 */
export function parseNumericZIndex(zIndexValue: string | undefined | null): number | null {
  return layoutEngine.parseNumericZIndex(zIndexValue);
}

/**
 * Determines whether an element creates a W3C CSS stacking context and returns the triggering property.
 */
export function getStackingContextReason(
  el: Element,
  style: CSSStyleDeclaration,
  parentStyle?: CSSStyleDeclaration | null,
): StackingTrigger | null {
  return layoutEngine.getStackingContextReason(el, style, parentStyle);
}

/**
 * Inspects an element's ancestor chain to identify every stacking context wrapping it
 * and determines which ancestor (if any) traps its `z-index`.
 */
export function diagnoseStackingContext(el: Element): StackingDiagnosis {
  return layoutEngine.diagnoseStackingContext(el);
}

/**
 * Internal helper returning both `StackingDiagnosis` and direct Element references for HUD dual-highlighting.
 */
export function diagnoseStackingContextDetailed(el: Element): DetailedStackingDiagnosis {
  return layoutEngine.diagnoseStackingContextDetailed(el);
}

/**
 * Scans `root` for elements with high `z-index` (`>= minZIndexThreshold`, default `50`)
 * or `position: fixed` elements captured inside `transform`/`filter`/`backdrop-filter`/`perspective`/`contain`/`will-change`
 * ancestors, exempting `:modal`/`:popover-open` top-layer elements and root `isolation: isolate` wrappers.
 */
export function findTrappedZIndexElements(
  root: Element | Document = document,
  maxDepth = 200,
  minZIndexThreshold = 50,
): StackingIssue[] {
  return layoutEngine.findTrappedZIndexElements(root, maxDepth, minZIndexThreshold);
}
