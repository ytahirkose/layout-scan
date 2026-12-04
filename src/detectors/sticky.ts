import {
  extractReactSource,
  getSafeComputedStyle,
  getSelectorPath,
  isBrowser,
  isVisibleElement,
  readStyleProperty,
  walkElements,
} from '../core/dom';
import type { StickyIssue } from '../types';

const BLOCKING_OVERFLOW_VALUES = new Set(['hidden', 'clip', 'auto', 'scroll']);

function isAutoOrEmpty(value: string): boolean {
  return !value || value === 'auto';
}

function parseExplicitPx(value: string): number | null {
  if (!value || value === 'auto' || value === 'none') return null;
  if (value.endsWith('px')) {
    const parsed = Number.parseFloat(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function describeOverflowBlocker(
  stickySelector: string,
  blockingSelector: string,
  prop: string,
  value: string,
): { message: string; suggestedFix: string } {
  if (value === 'hidden') {
    return {
      message: `${stickySelector} (position: sticky) is blocked by ancestor ${blockingSelector} with ${prop}: hidden, which creates an unscrollable container.`,
      suggestedFix: `Replace ${prop}: hidden with ${prop}: clip (if only clipping visuals) or remove overflow from ${blockingSelector}.`,
    };
  }

  if (value === 'clip') {
    return {
      message: `${stickySelector} (position: sticky) has ancestor ${blockingSelector} with ${prop}: clip (does not create a scroll container, but clips sticky overflow edges).`,
      suggestedFix: `Verify ${prop}: clip on ${blockingSelector} is only applied on the non-sticky axis, or remove ${prop}: clip if sticky content gets clipped.`,
    };
  }

  return {
    message: `${stickySelector} (position: sticky) is scoped to ancestor ${blockingSelector} (${prop}: ${value}) instead of the page viewport.`,
    suggestedFix: `Remove ${prop}: ${value} from ${blockingSelector} if ${stickySelector} is meant to stick to the viewport scroll.`,
  };
}

/**
 * Scans `root` for `position: sticky` elements that fail to stick due to ancestor overflow
 * containers, missing inset offsets (`top`/`bottom`/`left`/`right`), or insufficient parent scroll room.
 */
export function findBrokenSticky(
  root: Element | Document = document,
  maxDepth = 50,
): StickyIssue[] {
  if (!isBrowser()) return [];

  const issues: StickyIssue[] = [];

  walkElements(root, maxDepth, (el) => {
    const style = getSafeComputedStyle(el);
    if (!style || readStyleProperty(style, 'position') !== 'sticky') return;
    if (!isVisibleElement(el, style)) return;

    const selector = getSelectorPath(el);
    const reactSource = extractReactSource(el);

    // 1. Missing inset check (top/bottom/left/right all auto)
    const top = readStyleProperty(style, 'top');
    const bottom = readStyleProperty(style, 'bottom');
    const left = readStyleProperty(style, 'left');
    const right = readStyleProperty(style, 'right');

    if (
      isAutoOrEmpty(top) &&
      isAutoOrEmpty(bottom) &&
      isAutoOrEmpty(left) &&
      isAutoOrEmpty(right)
    ) {
      issues.push({
        type: 'sticky',
        selector,
        reason: 'missing-inset',
        ...(reactSource ? { reactSource } : {}),
        message: `${selector} has position: sticky but all insets (top, bottom, left, right) are auto.`,
        suggestedFix: `Add an explicit inset such as top: 0 (or bottom/left/right) on ${selector}.`,
      });
    }

    // 2. Ancestor overflow check before the root scroll element
    let ancestor: Element | null = el.parentElement;
    while (ancestor && ancestor !== document.documentElement) {
      const ancStyle = getSafeComputedStyle(ancestor);
      if (ancStyle) {
        const checks: Array<{ prop: string; val: string }> = [
          { prop: 'overflow', val: readStyleProperty(ancStyle, 'overflow') },
          { prop: 'overflow-x', val: readStyleProperty(ancStyle, 'overflow-x') },
          { prop: 'overflow-y', val: readStyleProperty(ancStyle, 'overflow-y') },
        ];

        const blocker = checks.find((entry) => BLOCKING_OVERFLOW_VALUES.has(entry.val));
        if (blocker) {
          const blockingSelector = getSelectorPath(ancestor);
          const blockingReactSource = extractReactSource(ancestor);
          const copy = describeOverflowBlocker(
            selector,
            blockingSelector,
            blocker.prop,
            blocker.val,
          );

          issues.push({
            type: 'sticky',
            selector,
            reason: 'ancestor-overflow',
            blockingSelector,
            overflowProperty: blocker.prop,
            overflowValue: blocker.val,
            ...(reactSource ? { reactSource } : {}),
            ...(blockingReactSource ? { blockingReactSource } : {}),
            message: copy.message,
            suggestedFix: copy.suggestedFix,
          });
          break;
        }
      }
      ancestor = ancestor.parentElement;
    }

    // 3. No scroll room check inside direct parent container
    const parent = el.parentElement;
    if (parent && parent !== document.documentElement && parent !== document.body) {
      const stickyRect = el.getBoundingClientRect();
      const parentRect = parent.getBoundingClientRect();
      const parentStyle = getSafeComputedStyle(parent);

      const hasMeasuredHeights = parentRect.height > 0 || stickyRect.height > 0;
      const explicitParentHeight = parentStyle
        ? parseExplicitPx(readStyleProperty(parentStyle, 'height'))
        : null;
      const explicitStickyHeight = parseExplicitPx(readStyleProperty(style, 'height'));

      const parentHeight =
        hasMeasuredHeights ? parentRect.height : (explicitParentHeight ?? 0);
      const stickyHeight =
        hasMeasuredHeights ? stickyRect.height : (explicitStickyHeight ?? 0);

      const canCheckExplicitZeroCase =
        hasMeasuredHeights ||
        (explicitParentHeight !== null && explicitStickyHeight !== null);

      if (canCheckExplicitZeroCase && parentHeight > 0 && parentHeight <= stickyHeight + 1) {
        const parentSelector = getSelectorPath(parent);
        issues.push({
          type: 'sticky',
          selector,
          reason: 'no-scroll-room',
          blockingSelector: parentSelector,
          ...(reactSource ? { reactSource } : {}),
          message: `${selector} (${Math.round(stickyHeight)}px tall) fills its parent ${parentSelector} (${Math.round(parentHeight)}px tall), leaving zero scroll room to stick.`,
          suggestedFix: `Ensure ${parentSelector} is taller than ${selector} (or avoid stretch alignment on ${selector} inside a flex/grid row).`,
        });
      }
    }
  });

  return issues;
}
