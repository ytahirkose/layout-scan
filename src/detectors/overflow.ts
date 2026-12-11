import { layoutEngine } from '../core/engine';
import type { OverflowIssue } from '../types';

/**
 * Scans `root` for visible elements overflowing the layout viewport horizontally
 * (accounting for `window.scrollX`), excluding descendants clipped by an ancestor
 * or `<html>` (`overflow-x: hidden | clip`), and deduplicating ancestor/descendant spam.
 */
export function findOverflowElements(
  root: Element | Document = document,
  tolerance = 1,
  maxDepth = 200,
): OverflowIssue[] {
  return layoutEngine.findOverflowElements(root, tolerance, maxDepth);
}
