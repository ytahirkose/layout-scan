import type { ReactSourceInfo } from "../../types";
import { extractReactSource } from "./react-source";
import { buildSelectorPath } from "./selectors";
import { getSafeComputedStyle } from "./styles";
import type { ScanContext, SiblingCache } from "./types";

export function createScanContext(): ScanContext {
  const styleCache = new WeakMap<Element, CSSStyleDeclaration | null>();
  const rectCache = new WeakMap<Element, DOMRect | null>();
  const selectorCache = new WeakMap<Element, string>();
  const reactCache = new WeakMap<Element, ReactSourceInfo | undefined>();
  const siblingCache: SiblingCache = new WeakMap();

  const getStyle = (el: Element): CSSStyleDeclaration | null => {
    if (styleCache.has(el)) return styleCache.get(el) ?? null;
    const computed = getSafeComputedStyle(el);
    styleCache.set(el, computed);
    return computed;
  };

  const getRect = (el: Element): DOMRect | null => {
    if (rectCache.has(el)) return rectCache.get(el) ?? null;
    let rect: DOMRect | null = null;
    if (typeof el.getBoundingClientRect === "function") {
      try {
        rect = el.getBoundingClientRect();
      } catch {
        rect = null;
      }
    }
    rectCache.set(el, rect);
    return rect;
  };

  const getSelector = (el: Element): string => {
    if (selectorCache.has(el)) return selectorCache.get(el) as string;
    const sel = buildSelectorPath(el, 0, siblingCache);
    selectorCache.set(el, sel);
    return sel;
  };

  const getReact = (el: Element): ReactSourceInfo | undefined => {
    if (reactCache.has(el)) return reactCache.get(el);
    const src = extractReactSource(el);
    reactCache.set(el, src);
    return src;
  };

  return {
    styleCache,
    rectCache,
    selectorCache,
    reactCache,
    getStyle,
    getRect,
    getSelector,
    getReact,
  };
}
