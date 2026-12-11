import { layoutEngine } from '../core/engine';
import type { StickyIssue } from '../types';

/**
 * Scans `root` for `position: sticky` elements that fail to stick due to ancestor `overflow: hidden`,
 * non-scrolling `overflow: auto|scroll` containers on the sticky axis, missing inset offsets,
 * or insufficient parent scroll room along the active sticky axis.
 * Note: `overflow: clip` is NOT flagged because it does not break `position: sticky`.
 */
export function findBrokenSticky(
  root: Element | Document = document,
  maxDepth = 200,
): StickyIssue[] {
  return layoutEngine.findBrokenSticky(root, maxDepth);
}
