import type { ReactSourceInfo } from "../../types";

/** @internal Sibling statistics of one parent node, used to build short unique selectors. */
export interface SiblingIndex {
  tagCounts: Map<string, number>;
  signatureCounts: Map<string, number>;
  positions: Map<Element, number>;
}

/** @internal Per-scan cache of sibling statistics, keyed by parent node (avoids O(n^2) selector builds). */
export type SiblingCache = WeakMap<Node, SiblingIndex>;

export interface ScanContext {
  styleCache: WeakMap<Element, CSSStyleDeclaration | null>;
  rectCache: WeakMap<Element, DOMRect | null>;
  selectorCache: WeakMap<Element, string>;
  reactCache: WeakMap<Element, ReactSourceInfo | undefined>;
  getStyle: (el: Element) => CSSStyleDeclaration | null;
  getRect: (el: Element) => DOMRect | null;
  getSelector: (el: Element) => string;
  getReact: (el: Element) => ReactSourceInfo | undefined;
}
