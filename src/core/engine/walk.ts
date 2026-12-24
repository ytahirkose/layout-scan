import { IGNORED_TAGS, isIgnoredElement } from "./ignore";

export const DEFAULT_MAX_DEPTH = 200;

/**
 * Traverses DOM elements under `root` in tree order (open shadow roots included), skipping ignored
 * subtrees and bounding depth by `maxDepth`. `onIgnored` gets the top element of each skipped subtree.
 */
export function walkElements(
  root: Element | Document,
  maxDepth: number,
  visitor: (el: Element, depth: number) => void,
  onIgnored?: (el: Element) => void,
): void {
  if (!root) return;
  const startNode =
    typeof Document !== "undefined" && root instanceof Document
      ? root.documentElement
      : "documentElement" in root && root.documentElement
        ? (root as Document).documentElement
        : (root as Element);
  if (!startNode) return;

  const stack: Array<{ el: Element; depth: number }> = [{ el: startNode, depth: 0 }];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const { el, depth } = current;

    if (isIgnoredElement(el)) {
      if (onIgnored && !IGNORED_TAGS.has(el.tagName.toUpperCase())) onIgnored(el);
      continue;
    }

    visitor(el, depth);

    if (depth >= maxDepth) continue;

    // Open shadow roots (closed roots report `shadowRoot === null` and stay opaque).
    const shadow = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
    if (shadow?.children) {
      const shadowChildren = shadow.children;
      for (let i = shadowChildren.length - 1; i >= 0; i--) {
        const child = shadowChildren[i];
        if (child) {
          stack.push({ el: child, depth: depth + 1 });
        }
      }
    }

    const children = el.children;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child) {
        stack.push({ el: child, depth: depth + 1 });
      }
    }
  }
}
