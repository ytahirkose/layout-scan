import type { ReactSourceInfo } from '../types';

const IGNORED_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'META',
  'HEAD',
  'LINK',
  'NOSCRIPT',
  'TITLE',
  'BASE',
]);

interface DebugSource {
  fileName?: string;
  lineNumber?: number;
  columnNumber?: number;
}

interface ReactComponentType {
  displayName?: string;
  name?: string;
  render?: ReactComponentType;
  type?: ReactComponentType;
}

type ReactFiberType = string | ReactComponentType | ((...args: unknown[]) => unknown);

interface ReactFiberNode {
  type?: ReactFiberType | null;
  return?: ReactFiberNode | null;
  _debugSource?: DebugSource;
  _debugOwner?: ReactFiberNode | null;
}

/**
 * Returns `true` when executing in a browser DOM environment.
 */
export function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

/**
 * Returns `true` if the element is non-visual metadata or explicitly marked with `data-layout-scan-ignore`.
 */
export function isIgnoredElement(el: Element | null | undefined): boolean {
  if (!el) return true;
  if (IGNORED_TAGS.has(el.tagName.toUpperCase())) return true;
  if (typeof el.closest === 'function' && el.closest('[data-layout-scan-ignore]')) {
    return true;
  }
  return false;
}

/**
 * Safely reads `getComputedStyle` for an element when in a browser context.
 */
export function getSafeComputedStyle(el: Element): CSSStyleDeclaration | null {
  if (!isBrowser() || typeof window.getComputedStyle !== 'function') {
    return null;
  }
  try {
    return window.getComputedStyle(el);
  } catch {
    return null;
  }
}

/**
 * Reads a CSS property value cleanly across standard `CSSStyleDeclaration` fields and `getPropertyValue`.
 */
export function readStyleProperty(style: CSSStyleDeclaration, prop: string): string {
  const value = style.getPropertyValue(prop);
  if (value) return value.trim();
  const camel = prop.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
  const raw = (style as unknown as Record<string, unknown>)[camel];
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Returns `true` when an element is rendered and visible (not `display: none`, `visibility: hidden`, or zero-rect).
 */
export function isVisibleElement(el: Element, style?: CSSStyleDeclaration | null): boolean {
  const computed = style ?? getSafeComputedStyle(el);
  if (!computed) return false;

  if (
    computed.display === 'none' ||
    computed.visibility === 'hidden' ||
    computed.visibility === 'collapse'
  ) {
    return false;
  }

  if (computed.display === 'contents') {
    return true;
  }

  if (typeof el.getBoundingClientRect !== 'function') {
    return false;
  }

  const rect = el.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

/**
 * Builds a readable, concise CSS selector path identifying the given element.
 */
export function getSelectorPath(el: Element | null | undefined): string {
  if (!el) return 'unknown';

  const parts: string[] = [];
  let current: Element | null = el;
  let steps = 0;

  while (current && current.nodeType === 1 && steps < 4) {
    const tag = current.tagName.toLowerCase();

    if (current.id) {
      parts.unshift(`#${escapeSelectorIdent(current.id)}`);
      break;
    }

    let segment = tag;
    const classList = typeof current.className === 'string'
      ? current.className.trim().split(/\s+/).filter(Boolean).slice(0, 2)
      : [];

    if (classList.length > 0) {
      segment += classList.map((cls) => `.${escapeSelectorIdent(cls)}`).join('');
    } else if (current.parentElement && tag !== 'html' && tag !== 'body') {
      const sameTagSiblings = Array.from(current.parentElement.children).filter(
        (child) => child.tagName === current?.tagName,
      );
      if (sameTagSiblings.length > 1) {
        const index = sameTagSiblings.indexOf(current) + 1;
        segment += `:nth-of-type(${index})`;
      }
    }

    parts.unshift(segment);
    if (tag === 'body' || tag === 'html') break;
    current = current.parentElement;
    steps++;
  }

  return parts.join(' > ') || el.tagName.toLowerCase();
}

function escapeSelectorIdent(ident: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(ident);
  }
  return ident.replace(/([^\w-])/g, '\\$1');
}

/**
 * Traverses DOM elements under `root`, skipping ignored subtrees and bounding depth by `maxDepth`.
 */
export function walkElements(
  root: Element | Document,
  maxDepth: number,
  visitor: (el: Element, depth: number) => void,
): void {
  const startNode = root instanceof Document ? root.documentElement : root;
  if (!startNode) return;

  const stack: Array<{ el: Element; depth: number }> = [{ el: startNode, depth: 0 }];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const { el, depth } = current;

    if (isIgnoredElement(el)) continue;

    visitor(el, depth);

    if (depth >= maxDepth) continue;

    const children = el.children;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child) {
        stack.push({ el: child, depth: depth + 1 });
      }
    }
  }
}

/**
 * Inspects React internal fiber keys (`__reactFiber$` / `__reactInternalInstance$`)
 * on a DOM node to extract the nearest component name and dev `_debugSource` location.
 */
export function extractReactSource(el: Element | null | undefined): ReactSourceInfo | undefined {
  if (!el || typeof el !== 'object') return undefined;

  const fiberKey = Object.keys(el).find(
    (key) => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'),
  );
  if (!fiberKey) return undefined;

  const hostFiber = (el as unknown as Record<string, unknown>)[fiberKey] as
    | ReactFiberNode
    | undefined;
  if (!hostFiber || typeof hostFiber !== 'object') return undefined;

  const hostDebugSource = hostFiber._debugSource ?? hostFiber._debugOwner?._debugSource;

  let cursor: ReactFiberNode | null | undefined = hostFiber;
  let componentFiber: ReactFiberNode | null = null;
  let componentName: string | undefined;
  let guard = 0;

  while (cursor && guard < 40) {
    const resolvedName = resolveFiberComponentName(cursor.type);
    if (resolvedName) {
      componentFiber = cursor;
      componentName = resolvedName;
      break;
    }
    cursor = cursor.return;
    guard++;
  }

  if (!componentName) {
    if (!hostDebugSource?.fileName) return undefined;
    return {
      componentName: 'UnknownComponent',
      fileName: hostDebugSource.fileName,
      lineNumber: hostDebugSource.lineNumber,
      columnNumber: hostDebugSource.columnNumber,
    };
  }

  const source =
    componentFiber?._debugSource ??
    componentFiber?._debugOwner?._debugSource ??
    hostDebugSource;

  return {
    componentName,
    ...(source?.fileName ? { fileName: source.fileName } : {}),
    ...(typeof source?.lineNumber === 'number' ? { lineNumber: source.lineNumber } : {}),
    ...(typeof source?.columnNumber === 'number' ? { columnNumber: source.columnNumber } : {}),
  };
}

function resolveFiberComponentName(
  type: ReactFiberNode['type'],
): string | undefined {
  if (!type || typeof type === 'string') return undefined;
  if (typeof type === 'function') {
    const fn = type as { displayName?: string; name?: string };
    return fn.displayName || fn.name || undefined;
  }
  if (typeof type === 'object') {
    return (
      type.displayName ||
      type.name ||
      type.render?.displayName ||
      type.render?.name ||
      type.type?.displayName ||
      type.type?.name ||
      undefined
    );
  }
  return undefined;
}
