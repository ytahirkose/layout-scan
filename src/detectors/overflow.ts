import {
  extractReactSource,
  getSafeComputedStyle,
  getSelectorPath,
  isBrowser,
  isVisibleElement,
  readStyleProperty,
  walkElements,
} from '../core/dom';
import type { OverflowIssue } from '../types';

const HORIZONTAL_CLIP_VALUES = new Set(['hidden', 'clip', 'auto', 'scroll']);

function isClippedByAncestor(el: Element, viewportWidth: number, tolerance: number): boolean {
  let ancestor: Element | null = el.parentElement;

  while (ancestor && ancestor !== document.documentElement) {
    const style = getSafeComputedStyle(ancestor);
    if (style) {
      const overflowX =
        readStyleProperty(style, 'overflow-x') || readStyleProperty(style, 'overflow');
      if (HORIZONTAL_CLIP_VALUES.has(overflowX)) {
        const ancRect = ancestor.getBoundingClientRect();
        const ancestorFitsViewport =
          ancRect.right <= viewportWidth + tolerance && ancRect.left >= -tolerance;
        if (ancestorFitsViewport) {
          return true;
        }
      }
    }
    ancestor = ancestor.parentElement;
  }

  return false;
}

/**
 * Scans `root` for visible elements overflowing the layout viewport horizontally,
 * excluding descendants visually clipped inside an ancestor with `overflow-x: hidden|clip|auto|scroll`.
 */
export function findOverflowElements(
  root: Element | Document = document,
  tolerance = 1,
  maxDepth = 50,
): OverflowIssue[] {
  if (!isBrowser()) return [];

  const viewportWidth =
    document.documentElement?.clientWidth || window.innerWidth || 0;
  if (viewportWidth <= 0) return [];

  const issues: OverflowIssue[] = [];

  walkElements(root, maxDepth, (el) => {
    if (el === document.documentElement || el === document.body) return;

    const style = getSafeComputedStyle(el);
    if (!style || !isVisibleElement(el, style)) return;

    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) return;

    const rightOverflow = rect.right - viewportWidth;
    const leftOverflow = -rect.left;
    const exceedsRight = rightOverflow > tolerance;
    const exceedsLeft = leftOverflow > tolerance;

    if (!exceedsRight && !exceedsLeft) return;
    if (isClippedByAncestor(el, viewportWidth, tolerance)) return;

    const overflowPx = Math.round(Math.max(rightOverflow, leftOverflow));
    const direction: OverflowIssue['direction'] =
      exceedsRight && exceedsLeft ? 'both' : exceedsRight ? 'right' : 'left';

    const selector = getSelectorPath(el);
    const reactSource = extractReactSource(el);

    issues.push({
      type: 'overflow',
      selector,
      overflowPx,
      direction,
      rect: {
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width),
      },
      viewportWidth,
      ...(reactSource ? { reactSource } : {}),
      message: `${selector} overflows the ${viewportWidth}px viewport by +${overflowPx}px on the ${direction} edge.`,
      suggestedFix: `Constrain width (max-width: 100%, min-width: 0 on flex/grid item) or fix horizontal offset on ${selector}.`,
    });
  });

  return issues;
}
