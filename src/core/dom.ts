import { layoutEngine } from './engine';
import type { ReactSourceInfo } from '../types';

/**
 * Returns `true` when executing in a browser DOM environment.
 */
export function isBrowser(): boolean {
  return layoutEngine.isBrowser();
}

/**
 * Returns `true` if the element is non-visual metadata or explicitly marked with `data-layout-scan-ignore`.
 */
export function isIgnoredElement(el: Element | null | undefined): boolean {
  return layoutEngine.isIgnoredElement(el);
}

/**
 * Safely reads `getComputedStyle` for an element when in a browser context.
 */
export function getSafeComputedStyle(el: Element): CSSStyleDeclaration | null {
  return layoutEngine.getSafeComputedStyle(el);
}

/**
 * Reads a CSS property value cleanly across standard `CSSStyleDeclaration` fields and `getPropertyValue`.
 */
export function readStyleProperty(style: CSSStyleDeclaration, prop: string): string {
  return layoutEngine.readStyleProperty(style, prop);
}

/**
 * Returns `true` when an element is rendered and visible (not `display: none`, `visibility: hidden`, or zero-rect).
 */
export function isVisibleElement(el: Element, style?: CSSStyleDeclaration | null): boolean {
  return layoutEngine.isVisibleElement(el, style);
}

/**
 * Builds a readable, concise CSS selector path identifying the given element (using `CSS.escape`
 * and `:nth-of-type(N)` disambiguation when sibling elements share the same tag and class prefix).
 */
export function getSelectorPath(el: Element | null | undefined): string {
  return layoutEngine.getSelectorPath(el);
}

/**
 * Traverses DOM elements under `root`, skipping ignored subtrees and bounding depth by `maxDepth`.
 */
export function walkElements(
  root: Element | Document,
  maxDepth: number,
  visitor: (el: Element, depth: number) => void,
): void {
  layoutEngine.walkElements(root, maxDepth, visitor);
}

/**
 * Inspects React internal fiber keys (`__reactFiber$` / `__reactInternalInstance$`)
 * on a DOM node to extract the nearest component name and source location.
 * Parses React 19 `_debugStack?.stack` first, falling back cleanly to React 18 `_debugSource`.
 */
export function extractReactSource(
  el: Element | null | undefined,
): ReactSourceInfo | undefined {
  return layoutEngine.extractReactSource(el);
}
