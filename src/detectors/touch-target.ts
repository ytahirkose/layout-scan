import { layoutEngine } from '../core/engine';
import type { TouchTargetIssue } from '../types';

/**
 * Scans `root` for visible interactive elements (`button`, `a[href]`, `input:not([type="hidden"])`,
 * `select`, `textarea`, `[role="button"]`, `[role="link"]`, `[tabindex]:not([tabindex="-1"])`)
 * smaller than `minTouchTargetPx` (default `44` on mobile/tablet viewports `<= 1024px`, `24` on desktop).
 *
 * Targets below `24px` are marked `severity: 'error'` (WCAG 2.2 AA SC 2.5.8 failure) and include
 * crowding/spacing diagnostics against the nearest non-nested interactive neighbor when `< 24px` apart.
 * Targets `>= 24px` and `< minTouchTargetPx` are marked `severity: 'warning'`.
 */
export function findSmallTouchTargets(
  root: Element | Document = document,
  minTouchTargetPx?: number,
  maxDepth = 200,
): TouchTargetIssue[] {
  return layoutEngine.findSmallTouchTargets(root, minTouchTargetPx, maxDepth);
}
