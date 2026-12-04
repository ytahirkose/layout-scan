import {
  extractReactSource,
  getSafeComputedStyle,
  getSelectorPath,
  isBrowser,
  isVisibleElement,
  readStyleProperty,
  walkElements,
} from '../core/dom';
import type {
  StackingContextInfo,
  StackingDiagnosis,
  StackingIssue,
} from '../types';

export interface StackingTrigger {
  reason: string;
  property: string;
  value: string;
}

const FLEX_OR_GRID_DISPLAYS = new Set([
  'flex',
  'inline-flex',
  'grid',
  'inline-grid',
]);

const NON_NONE_STACKING_PROPS: Array<{
  props: string[];
  displayProp: string;
  reason: string;
}> = [
  { props: ['transform'], displayProp: 'transform', reason: 'transform creates a stacking context' },
  { props: ['translate'], displayProp: 'translate', reason: 'CSS translate creates a stacking context' },
  { props: ['scale'], displayProp: 'scale', reason: 'CSS scale creates a stacking context' },
  { props: ['rotate'], displayProp: 'rotate', reason: 'CSS rotate creates a stacking context' },
  { props: ['filter'], displayProp: 'filter', reason: 'filter creates a stacking context' },
  {
    props: ['backdrop-filter', '-webkit-backdrop-filter'],
    displayProp: 'backdrop-filter',
    reason: 'backdrop-filter creates a stacking context',
  },
  { props: ['perspective'], displayProp: 'perspective', reason: 'perspective creates a stacking context' },
  { props: ['clip-path'], displayProp: 'clip-path', reason: 'clip-path creates a stacking context' },
  {
    props: ['mask', 'mask-image', '-webkit-mask', '-webkit-mask-image'],
    displayProp: 'mask',
    reason: 'mask creates a stacking context',
  },
  {
    props: ['view-transition-name'],
    displayProp: 'view-transition-name',
    reason: 'view-transition-name creates a stacking context',
  },
];

const CONTAIN_STACKING_RE = /\b(layout|paint|strict|content)\b/i;
const WILL_CHANGE_STACKING_RE =
  /\b(transform|opacity|filter|backdrop-filter|z-index|perspective|clip-path|mask|mix-blend-mode|isolation|translate|scale|rotate)\b/i;
const CONTAINER_TYPE_RE = /\b(size|inline-size)\b/i;

/**
 * Parses a computed `z-index` string into an integer if explicit, or `null` for `'auto'` / unset.
 */
export function parseNumericZIndex(zIndexValue: string | undefined | null): number | null {
  if (!zIndexValue) return null;
  const trimmed = zIndexValue.trim();
  if (!trimmed || trimmed === 'auto') return null;
  const num = Number(trimmed);
  return Number.isInteger(num) ? num : null;
}

/**
 * Determines whether an element creates a W3C CSS stacking context and returns the triggering property.
 */
export function getStackingContextReason(
  el: Element,
  style: CSSStyleDeclaration,
  parentStyle?: CSSStyleDeclaration | null,
): StackingTrigger | null {
  if (typeof document !== 'undefined' && el === document.documentElement) {
    return {
      reason: 'root document element',
      property: 'root',
      value: 'html',
    };
  }

  const position = readStyleProperty(style, 'position');
  const zIndex = readStyleProperty(style, 'z-index') || 'auto';
  const numericZIndex = parseNumericZIndex(zIndex);

  if (position === 'fixed') {
    return {
      reason: 'position: fixed creates a stacking context',
      property: 'position',
      value: 'fixed',
    };
  }

  if (position === 'sticky') {
    return {
      reason: 'position: sticky creates a stacking context',
      property: 'position',
      value: 'sticky',
    };
  }

  if (position && position !== 'static' && numericZIndex !== null) {
    return {
      reason: `positioned element with z-index: ${zIndex}`,
      property: 'z-index',
      value: zIndex,
    };
  }

  const parentDisplay = parentStyle ? readStyleProperty(parentStyle, 'display') : '';
  if (FLEX_OR_GRID_DISPLAYS.has(parentDisplay) && numericZIndex !== null) {
    return {
      reason: `flex/grid child with z-index: ${zIndex}`,
      property: 'z-index',
      value: zIndex,
    };
  }

  const opacityRaw = readStyleProperty(style, 'opacity');
  if (opacityRaw !== '') {
    const opacity = Number.parseFloat(opacityRaw);
    if (!Number.isNaN(opacity) && opacity < 1) {
      return {
        reason: `opacity: ${opacityRaw} (< 1) creates a stacking context`,
        property: 'opacity',
        value: opacityRaw,
      };
    }
  }

  for (const rule of NON_NONE_STACKING_PROPS) {
    for (const prop of rule.props) {
      const value = readStyleProperty(style, prop);
      if (value && value !== 'none') {
        return {
          reason: rule.reason,
          property: rule.displayProp,
          value,
        };
      }
    }
  }

  const isolation = readStyleProperty(style, 'isolation');
  if (isolation === 'isolate') {
    return {
      reason: 'isolation: isolate creates a stacking context',
      property: 'isolation',
      value: 'isolate',
    };
  }

  const mixBlendMode = readStyleProperty(style, 'mix-blend-mode');
  if (mixBlendMode && mixBlendMode !== 'normal') {
    return {
      reason: `mix-blend-mode: ${mixBlendMode} creates a stacking context`,
      property: 'mix-blend-mode',
      value: mixBlendMode,
    };
  }

  const contain = readStyleProperty(style, 'contain');
  if (contain && CONTAIN_STACKING_RE.test(contain)) {
    return {
      reason: `contain: ${contain} creates a stacking context`,
      property: 'contain',
      value: contain,
    };
  }

  const willChange = readStyleProperty(style, 'will-change');
  if (willChange && willChange !== 'auto' && WILL_CHANGE_STACKING_RE.test(willChange)) {
    return {
      reason: `will-change: ${willChange} creates a stacking context`,
      property: 'will-change',
      value: willChange,
    };
  }

  const containerType = readStyleProperty(style, 'container-type');
  if (containerType && CONTAINER_TYPE_RE.test(containerType)) {
    return {
      reason: `container-type: ${containerType} creates a stacking context`,
      property: 'container-type',
      value: containerType,
    };
  }

  const transformStyle = readStyleProperty(style, 'transform-style');
  if (transformStyle === 'preserve-3d') {
    return {
      reason: 'transform-style: preserve-3d creates a stacking context',
      property: 'transform-style',
      value: 'preserve-3d',
    };
  }

  return null;
}

function buildStackingFix(
  trappedBy: StackingContextInfo,
  elementZIndex: string,
  isFixed: boolean,
): string {
  if (
    isFixed &&
    ['transform', 'filter', 'backdrop-filter', 'perspective', 'contain', 'will-change'].includes(
      trappedBy.property,
    )
  ) {
    return `Portal this fixed element to document.body, or remove ${trappedBy.property}: ${trappedBy.value} from ${trappedBy.selector} (which captures fixed positioning).`;
  }

  if (trappedBy.property === 'z-index') {
    return `Raise z-index on ${trappedBy.selector} (currently ${trappedBy.zIndex}) above competing siblings, remove its z-index, or portal this element out of ${trappedBy.selector}.`;
  }

  return `Move/remove ${trappedBy.property}: ${trappedBy.value} on ${trappedBy.selector} (e.g. onto a leaf wrapper or ::before) or portal this z-index: ${elementZIndex} element outside ${trappedBy.selector}.`;
}

/**
 * Inspects an element's ancestor chain to identify every stacking context wrapping it
 * and determines which ancestor (if any) traps its `z-index`.
 */
export function diagnoseStackingContext(el: Element): StackingDiagnosis {
  const elementSelector = getSelectorPath(el);
  const reactSource = extractReactSource(el);
  const style = getSafeComputedStyle(el);
  const zIndex = style ? readStyleProperty(style, 'z-index') || 'auto' : 'auto';
  const numericZIndex = parseNumericZIndex(zIndex);
  const isFixed = style ? readStyleProperty(style, 'position') === 'fixed' : false;

  const stackingChain: StackingContextInfo[] = [];
  let cursor: Element | null = el.parentElement;

  while (cursor && cursor !== document.documentElement) {
    const ancStyle = getSafeComputedStyle(cursor);
    if (ancStyle) {
      const ancParentStyle = cursor.parentElement
        ? getSafeComputedStyle(cursor.parentElement)
        : null;
      const trigger = getStackingContextReason(cursor, ancStyle, ancParentStyle);
      if (trigger) {
        const ancZ = readStyleProperty(ancStyle, 'z-index') || 'auto';
        const ancReactSource = extractReactSource(cursor);
        stackingChain.push({
          selector: getSelectorPath(cursor),
          tagName: cursor.tagName.toLowerCase(),
          zIndex: ancZ,
          numericZIndex: parseNumericZIndex(ancZ),
          reason: trigger.reason,
          property: trigger.property,
          value: trigger.value,
          ...(ancReactSource ? { reactSource: ancReactSource } : {}),
        });
      }
    }
    cursor = cursor.parentElement;
  }

  const trappedBy = stackingChain[0] ?? null;
  if (!trappedBy) {
    return {
      elementSelector,
      zIndex,
      numericZIndex,
      ...(reactSource ? { reactSource } : {}),
      stackingChain,
      trappedBy: null,
      rootCause: `${elementSelector} participates directly in the root stacking context (untrapped).`,
      suggestedFix: 'No stacking context trap detected.',
    };
  }

  const rootCause =
    trappedBy.numericZIndex === null
      ? `${elementSelector} (z-index: ${zIndex}) is trapped inside ${trappedBy.selector} because ${trappedBy.property}: ${trappedBy.value} establishes a new stacking context at z-index: auto.`
      : `${elementSelector} (z-index: ${zIndex}) is scoped inside ${trappedBy.selector} (z-index: ${trappedBy.zIndex}) and cannot stack above siblings outside ${trappedBy.selector}.`;

  return {
    elementSelector,
    zIndex,
    numericZIndex,
    ...(reactSource ? { reactSource } : {}),
    stackingChain,
    trappedBy,
    rootCause,
    suggestedFix: buildStackingFix(trappedBy, zIndex, isFixed),
  };
}

/**
 * Scans `root` for elements with high `z-index` (`>= minZIndexThreshold`) trapped inside an
 * unexpected non-root stacking context.
 */
export function findTrappedZIndexElements(
  root: Element | Document = document,
  maxDepth = 50,
  minZIndexThreshold = 10,
): StackingIssue[] {
  if (!isBrowser()) return [];

  const issues: StackingIssue[] = [];

  walkElements(root, maxDepth, (el) => {
    if (el === document.documentElement || el === document.body) return;

    const style = getSafeComputedStyle(el);
    if (!style || !isVisibleElement(el, style)) return;

    const zIndexRaw = readStyleProperty(style, 'z-index');
    const numericZIndex = parseNumericZIndex(zIndexRaw);
    if (numericZIndex === null || numericZIndex < minZIndexThreshold) return;

    const position = readStyleProperty(style, 'position');
    const parentStyle = el.parentElement ? getSafeComputedStyle(el.parentElement) : null;
    const parentDisplay = parentStyle ? readStyleProperty(parentStyle, 'display') : '';
    const participatesInStacking =
      (position !== '' && position !== 'static') || FLEX_OR_GRID_DISPLAYS.has(parentDisplay);

    if (!participatesInStacking) return;

    const diagnosis = diagnoseStackingContext(el);
    const trap = diagnosis.trappedBy;
    if (!trap) return;

    const isUnexpectedTrap =
      trap.numericZIndex === null || trap.numericZIndex < numericZIndex;
    if (!isUnexpectedTrap) return;

    issues.push({
      type: 'stacking',
      selector: diagnosis.elementSelector,
      zIndex: numericZIndex,
      trappedBySelector: trap.selector,
      trappedByReason: trap.reason,
      trappedByProperty: trap.property,
      trappedByValue: trap.value,
      trappedByZIndex: trap.zIndex,
      stackingChain: diagnosis.stackingChain,
      ...(diagnosis.reactSource ? { reactSource: diagnosis.reactSource } : {}),
      ...(trap.reactSource ? { trappedByReactSource: trap.reactSource } : {}),
      message: diagnosis.rootCause,
      suggestedFix: diagnosis.suggestedFix,
    });
  });

  return issues;
}
