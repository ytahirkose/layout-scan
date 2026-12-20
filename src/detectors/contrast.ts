import { layoutEngine } from '../core/engine';
import type { ContrastIssue } from '../types';

/**
 * Scans `root` for visible text-bearing elements failing WCAG 2.1/2.2 AA contrast ratios
 * (`4.5:1` normal text, `3:1` large text `>= 24px` or `>= 18.66px` bold).
 *
 * Supports `rgb()`, `rgba()`, space-separated `rgb(r g b / a)`, `#rgb`/`#rgba`/`#rrggbb`/`#rrggbbaa`,
 * `transparent`, and CSS Color 4 named colors with ancestor background alpha compositing (falling back
 * to white `#ffffff` canvas when transparent). Skips elements over non-solid `background-image`
 * gradients/images to prevent false positives. Emits a deterministic compliant `suggestedColor` hex fix.
 */
export function findLowContrastElements(
  root: Element | Document = document,
  maxDepth = 200,
): ContrastIssue[] {
  return layoutEngine.findLowContrastElements(root, maxDepth);
}
