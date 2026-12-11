import type {
  ClsIssue,
  ClsRectSnapshot,
  ClsSourceInfo,
  LayoutReport,
  LayoutScanOptions,
  OverflowIssue,
  ReactSourceInfo,
  StackingContextInfo,
  StackingDiagnosis,
  StackingIssue,
  StickyIssue,
} from '../types';

export interface StackingTrigger {
  reason: string;
  property: string;
  value: string;
}

export interface PageAuditInput {
  overflowTolerance: number;
  minZIndexThreshold: number;
  maxDepth: number;
  waitForClsMs: number;
}

export interface DetailedStackingDiagnosis {
  diagnosis: StackingDiagnosis;
  trappedByElement: Element | null;
  fixedCaptor: { info: StackingContextInfo; element: Element } | null;
  /** Stacking context element enclosing `trappedByElement` (`null` = root stacking context). */
  outerContextElement?: Element | null;
}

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

export interface RawLayoutShiftSource {
  node?: Node | null;
  previousRect?: DOMRectReadOnly;
  currentRect?: DOMRectReadOnly;
}

export interface RawLayoutShiftEntry extends PerformanceEntry {
  value?: number;
  hadRecentInput?: boolean;
  sources?: RawLayoutShiftSource[];
}

/**
 * Self-contained CSS geometry & diagnostic engine factory.
 *
 * IMPORTANT: Keep this function 100% self-contained with ZERO references to outer module
 * variables or runtime imports so `createLayoutEngine.toString()` can be serialized directly
 * into Playwright `page.evaluate` and Chrome DevTools Protocol `Runtime.evaluate`.
 */
export function createLayoutEngine() {
  const DEFAULT_MAX_DEPTH = 200;
  const COMPETITOR_SEARCH_BUDGET = 4000;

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

  const FLEX_OR_GRID_DISPLAYS = new Set([
    'flex',
    'inline-flex',
    'grid',
    'inline-grid',
  ]);

  const HORIZONTAL_CLIP_VALUES = new Set(['hidden', 'clip', 'auto', 'scroll']);
  const ROOT_CLIP_VALUES = new Set(['hidden', 'clip']);
  const OVERFLOW_SCROLL_VALUES = new Set(['auto', 'scroll']);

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

  const FIXED_CAPTOR_PROPS = new Set([
    'transform',
    'translate',
    'scale',
    'rotate',
    'filter',
    'backdrop-filter',
    'perspective',
    'contain',
    'will-change',
  ]);

  const ROOT_ISOLATION_SELECTOR =
    '#__next, #root, #app, [data-radix-portal], [data-overlay-container]';

  const CONTAIN_STACKING_RE = /\b(layout|paint|strict|content)\b/i;
  const WILL_CHANGE_STACKING_RE =
    /\b(transform|opacity|filter|backdrop-filter|z-index|perspective|clip-path|mask|mix-blend-mode|isolation|translate|scale|rotate)\b/i;
  const CONTAINER_TYPE_RE = /\b(size|inline-size)\b/i;
  const REACT_INTERNAL_FRAME_RE =
    /node_modules[/\\](?:react|react-dom|scheduler)|react[_-]jsx-dev-runtime|react\.development|react-dom\.development|\b(?:jsxDEV|jsxWithValidation|jsxWithValidationStatic|jsxWithValidationDynamic|createElementWithValidation|react-stack-top-frame)\b/i;

  const attachNonEnumerable = <T extends object, K extends PropertyKey>(
    target: T,
    key: K,
    value: unknown,
  ): void => {
    if (value === undefined || value === null) return;
    try {
      Object.defineProperty(target, key, {
        value,
        enumerable: false,
        configurable: true,
        writable: true,
      });
    } catch {
      // Ignore non-extensible objects
    }
  };

  const makeElementWeakRef = (el: Element | null | undefined): WeakRef<Element> | undefined => {
    if (!el || typeof WeakRef === 'undefined') return undefined;
    try {
      return new WeakRef(el);
    } catch {
      return undefined;
    }
  };

  const isBrowser = (): boolean =>
    typeof window !== 'undefined' && typeof document !== 'undefined';

  /** Returns the shadow host when `node` is the top of an open/closed shadow tree. */
  const getShadowHost = (node: Node | null | undefined): Element | null => {
    if (!node || node.nodeType !== 11) return null;
    const host = (node as ShadowRoot).host;
    return host && host.nodeType === 1 ? host : null;
  };

  /** Flat-tree-ish parent: `parentElement`, or the shadow host for top-level shadow children. */
  const getComposedParent = (el: Element): Element | null => {
    if (el.parentElement) return el.parentElement;
    return getShadowHost(el.parentNode);
  };

  const isIgnoredElement = (el: Element | null | undefined): boolean => {
    if (!el) return true;
    if (IGNORED_TAGS.has(el.tagName.toUpperCase())) return true;
    let node: Element | null = el;
    let hops = 0;
    while (node && hops < 32) {
      if (typeof node.closest === 'function' && node.closest('[data-layout-scan-ignore]')) {
        return true;
      }
      const rootNode: Node | null =
        typeof node.getRootNode === 'function' ? node.getRootNode() : null;
      node = getShadowHost(rootNode);
      hops++;
    }
    return false;
  };

  const getSafeComputedStyle = (el: Element): CSSStyleDeclaration | null => {
    if (!isBrowser() || typeof window.getComputedStyle !== 'function') {
      return null;
    }
    try {
      return window.getComputedStyle(el);
    } catch {
      return null;
    }
  };

  const readStyleProperty = (style: CSSStyleDeclaration, prop: string): string => {
    const value = style.getPropertyValue(prop);
    if (value) return value.trim();
    const camel = prop.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    const raw = (style as unknown as Record<string, unknown>)[camel];
    return typeof raw === 'string' ? raw.trim() : '';
  };

  const escapeSelectorIdent = (ident: string): string => {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(ident);
    }
    return ident.replace(/([^\w-])/g, '\\$1');
  };

  const getClassPrefix = (node: Element): string[] => {
    const rawClass =
      typeof node.className === 'string'
        ? node.className
        : typeof node.getAttribute === 'function'
          ? node.getAttribute('class') ?? ''
          : '';
    return rawClass.trim().split(/\s+/).filter(Boolean).slice(0, 2);
  };

  const getSelectorPath = (el: Element | null | undefined, shadowHops = 0): string => {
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
      const classList = getClassPrefix(current);

      if (classList.length > 0) {
        segment += classList.map((cls) => `.${escapeSelectorIdent(cls)}`).join('');
      }

      const siblingContainer = current.parentNode as (ParentNode & Node) | null;
      if (
        siblingContainer &&
        'children' in siblingContainer &&
        tag !== 'html' &&
        tag !== 'body'
      ) {
        const sameTagSiblings = Array.from(siblingContainer.children).filter(
          (child) => child.tagName === current?.tagName,
        );
        const hasDuplicateSiblingSegment =
          classList.length === 0
            ? sameTagSiblings.length > 1
            : sameTagSiblings.filter((child) => {
                const siblingClasses = getClassPrefix(child);
                return (
                  siblingClasses.length === classList.length &&
                  siblingClasses.every((cls, idx) => cls === classList[idx])
                );
              }).length > 1;

        if (hasDuplicateSiblingSegment) {
          const index = sameTagSiblings.indexOf(current) + 1;
          segment += `:nth-of-type(${index})`;
        }
      }

      parts.unshift(segment);
      if (tag === 'body' || tag === 'html') break;
      current = current.parentElement;
      steps++;
    }

    const localPath = parts.join(' > ') || el.tagName.toLowerCase();
    const rootNode: Node | null = typeof el.getRootNode === 'function' ? el.getRootNode() : null;
    const host = getShadowHost(rootNode);
    if (host && shadowHops < 8) {
      // `>>>` marks an open shadow-root boundary (resolved by the screenshot overlay helper).
      return `${getSelectorPath(host, shadowHops + 1)} >>> ${localPath}`;
    }
    return localPath;
  };

  interface DebugSourceLike {
    fileName?: string;
    lineNumber?: number;
    columnNumber?: number;
  }

  interface DebugStackLike {
    stack?: string;
  }

  interface FiberComponentTypeLike {
    displayName?: string;
    name?: string;
    render?: FiberComponentTypeLike;
    type?: FiberComponentTypeLike;
  }

  interface FiberNodeLike {
    type?: string | FiberComponentTypeLike | ((...args: unknown[]) => unknown) | null;
    return?: FiberNodeLike | null;
    _debugSource?: DebugSourceLike;
    _debugStack?: DebugStackLike | Error | string | null;
    _debugOwner?: FiberNodeLike | null;
  }

  const resolveFiberComponentName = (
    type: FiberNodeLike['type'],
  ): string | undefined => {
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
  };

  const parseReactDebugStack = (
    debugStack: FiberNodeLike['_debugStack'],
  ): {
    fnName?: string;
    fileName: string;
    lineNumber: number;
    columnNumber: number;
  } | null => {
    const stackText =
      typeof debugStack === 'string'
        ? debugStack
        : debugStack && typeof debugStack === 'object' && typeof debugStack.stack === 'string'
          ? debugStack.stack
          : '';
    if (!stackText) return null;

    const lines = stackText.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line === 'Error' || line.startsWith('Error:')) continue;
      if (REACT_INTERNAL_FRAME_RE.test(line)) continue;

      let fnName: string | undefined;
      let target = line;

      if (target.startsWith('at ')) {
        target = target.slice(3).trim();
        const openIdx = target.lastIndexOf(' (');
        if (openIdx !== -1 && target.endsWith(')')) {
          fnName = target.slice(0, openIdx).trim() || undefined;
          target = target.slice(openIdx + 2, -1).trim();
        }
      } else {
        const atIdx = target.indexOf('@');
        if (atIdx !== -1) {
          fnName = target.slice(0, atIdx).trim() || undefined;
          target = target.slice(atIdx + 1).trim();
        }
      }

      const locMatch = target.match(/^(.*?):(\d+):(\d+)$/);
      if (!locMatch) continue;

      const rawFile = locMatch[1] ?? '';
      const lineNumber = Number.parseInt(locMatch[2] ?? '', 10);
      const columnNumber = Number.parseInt(locMatch[3] ?? '', 10);
      if (!rawFile || Number.isNaN(lineNumber) || Number.isNaN(columnNumber)) {
        continue;
      }

      let fileName = rawFile.replace(/\?[^/\\]*$/, '');
      if (fileName.startsWith('webpack-internal:///./')) {
        fileName = fileName.slice('webpack-internal:///./'.length);
      } else if (fileName.startsWith('webpack-internal:///')) {
        fileName = fileName.slice('webpack-internal:///'.length);
      } else if (fileName.startsWith('file:///')) {
        fileName = fileName.slice('file://'.length);
      }

      return {
        ...(fnName ? { fnName } : {}),
        fileName,
        lineNumber,
        columnNumber,
      };
    }

    return null;
  };

  const extractReactSource = (
    el: Element | null | undefined,
  ): ReactSourceInfo | undefined => {
    if (!el || typeof el !== 'object') return undefined;

    const fiberKey = Object.keys(el).find(
      (key) => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'),
    );
    if (!fiberKey) return undefined;

    const hostFiber = (el as unknown as Record<string, unknown>)[fiberKey] as
      | FiberNodeLike
      | undefined;
    if (!hostFiber || typeof hostFiber !== 'object') return undefined;

    let cursor: FiberNodeLike | null | undefined = hostFiber;
    let componentFiber: FiberNodeLike | null = null;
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

    // React 19: parse `_debugStack?.stack` FIRST (hostFiber holds the JSX creation site stack).
    const stackLocation =
      parseReactDebugStack(hostFiber._debugStack) ??
      parseReactDebugStack(componentFiber?._debugStack) ??
      parseReactDebugStack(componentFiber?._debugOwner?._debugStack) ??
      parseReactDebugStack(hostFiber._debugOwner?._debugStack);

    // React 18 fallback: `_debugSource`
    const legacySource =
      componentFiber?._debugSource ??
      componentFiber?._debugOwner?._debugSource ??
      hostFiber._debugSource ??
      hostFiber._debugOwner?._debugSource;

    const resolvedComponentName = componentName || stackLocation?.fnName;

    if (stackLocation) {
      return {
        componentName: resolvedComponentName || 'UnknownComponent',
        fileName: stackLocation.fileName,
        lineNumber: stackLocation.lineNumber,
        columnNumber: stackLocation.columnNumber,
      };
    }

    if (!resolvedComponentName) {
      if (!legacySource?.fileName) return undefined;
      return {
        componentName: 'UnknownComponent',
        fileName: legacySource.fileName,
        lineNumber: legacySource.lineNumber,
        columnNumber: legacySource.columnNumber,
      };
    }

    return {
      componentName: resolvedComponentName,
      ...(legacySource?.fileName ? { fileName: legacySource.fileName } : {}),
      ...(typeof legacySource?.lineNumber === 'number'
        ? { lineNumber: legacySource.lineNumber }
        : {}),
      ...(typeof legacySource?.columnNumber === 'number'
        ? { columnNumber: legacySource.columnNumber }
        : {}),
    };
  };

  const createScanContext = (): ScanContext => {
    const styleCache = new WeakMap<Element, CSSStyleDeclaration | null>();
    const rectCache = new WeakMap<Element, DOMRect | null>();
    const selectorCache = new WeakMap<Element, string>();
    const reactCache = new WeakMap<Element, ReactSourceInfo | undefined>();

    const getStyle = (el: Element): CSSStyleDeclaration | null => {
      if (styleCache.has(el)) return styleCache.get(el) ?? null;
      const computed = getSafeComputedStyle(el);
      styleCache.set(el, computed);
      return computed;
    };

    const getRect = (el: Element): DOMRect | null => {
      if (rectCache.has(el)) return rectCache.get(el) ?? null;
      let rect: DOMRect | null = null;
      if (typeof el.getBoundingClientRect === 'function') {
        try {
          rect = el.getBoundingClientRect();
        } catch {
          rect = null;
        }
      }
      rectCache.set(el, rect);
      return rect;
    };

    const getSelector = (el: Element): string => {
      if (selectorCache.has(el)) return selectorCache.get(el) as string;
      const sel = getSelectorPath(el);
      selectorCache.set(el, sel);
      return sel;
    };

    const getReact = (el: Element): ReactSourceInfo | undefined => {
      if (reactCache.has(el)) return reactCache.get(el);
      const src = extractReactSource(el);
      reactCache.set(el, src);
      return src;
    };

    return {
      styleCache,
      rectCache,
      selectorCache,
      reactCache,
      getStyle,
      getRect,
      getSelector,
      getReact,
    };
  };

  const isVisibleElement = (
    el: Element,
    style?: CSSStyleDeclaration | null,
    ctx?: ScanContext,
  ): boolean => {
    const computed = style ?? (ctx ? ctx.getStyle(el) : getSafeComputedStyle(el));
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

    const rect = ctx
      ? ctx.getRect(el)
      : typeof el.getBoundingClientRect === 'function'
        ? el.getBoundingClientRect()
        : null;
    if (!rect) return false;
    return rect.width > 0 || rect.height > 0;
  };

  const walkElements = (
    root: Element | Document,
    maxDepth: number,
    visitor: (el: Element, depth: number) => void,
  ): void => {
    if (!root) return;
    const startNode =
      typeof Document !== 'undefined' && root instanceof Document
        ? root.documentElement
        : 'documentElement' in root && root.documentElement
          ? (root as Document).documentElement
          : (root as Element);
    if (!startNode) return;

    const stack: Array<{ el: Element; depth: number }> = [{ el: startNode, depth: 0 }];

    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) continue;
      const { el, depth } = current;

      if (isIgnoredElement(el)) continue;

      visitor(el, depth);

      if (depth >= maxDepth) continue;

      // Open shadow roots (closed roots report `shadowRoot === null` and stay opaque).
      const shadow = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
      if (shadow && shadow.children) {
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
  };

  const parseNumericZIndex = (zIndexValue: string | undefined | null): number | null => {
    if (!zIndexValue) return null;
    const trimmed = zIndexValue.trim();
    if (!trimmed || trimmed === 'auto') return null;
    const num = Number(trimmed);
    return Number.isInteger(num) ? num : null;
  };

  const isTopLayerElement = (el: Element): boolean => {
    if (typeof el.matches !== 'function') return false;
    for (const pseudo of [':modal', ':popover-open']) {
      try {
        if (el.matches(pseudo)) return true;
      } catch {
        // Ignore unsupported pseudo-selectors in older DOM engines
      }
    }
    return false;
  };

  const matchesRootIsolationSelector = (el: Element): boolean => {
    if (typeof el.matches !== 'function') return false;
    try {
      return el.matches(ROOT_ISOLATION_SELECTOR);
    } catch {
      return false;
    }
  };

  const getStackingContextReason = (
    el: Element,
    style: CSSStyleDeclaration,
    parentStyle?: CSSStyleDeclaration | null,
  ): StackingTrigger | null => {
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

    // Checked last so root wrappers with ONLY `isolation: isolate` are cleanly identifiable.
    const isolation = readStyleProperty(style, 'isolation');
    if (isolation === 'isolate') {
      return {
        reason: 'isolation: isolate creates a stacking context',
        property: 'isolation',
        value: 'isolate',
      };
    }

    return null;
  };

  const buildStackingFix = (
    trappedBy: StackingContextInfo,
    elementZIndex: string,
    isFixed: boolean,
  ): string => {
    if (isFixed && FIXED_CAPTOR_PROPS.has(trappedBy.property)) {
      return `Portal this fixed element to document.body, or remove ${trappedBy.property}: ${trappedBy.value} from ${trappedBy.selector} (which captures fixed positioning).`;
    }

    if (trappedBy.property === 'z-index') {
      return `Raise z-index on ${trappedBy.selector} (currently ${trappedBy.zIndex}) above competing siblings, remove its z-index, or portal this element out of ${trappedBy.selector}.`;
    }

    return `Move/remove ${trappedBy.property}: ${trappedBy.value} on ${trappedBy.selector} (e.g. onto a leaf wrapper or ::before) or portal this z-index: ${elementZIndex} element outside ${trappedBy.selector}.`;
  };

  const diagnoseStackingContextDetailed = (
    el: Element,
    ctx?: ScanContext,
  ): DetailedStackingDiagnosis => {
    const scanCtx = ctx ?? createScanContext();
    const elementSelector = scanCtx.getSelector(el);
    const reactSource = scanCtx.getReact(el);
    const style = scanCtx.getStyle(el);
    const zIndex = style ? readStyleProperty(style, 'z-index') || 'auto' : 'auto';
    const numericZIndex = parseNumericZIndex(zIndex);
    const isFixed = style ? readStyleProperty(style, 'position') === 'fixed' : false;

    if (isTopLayerElement(el)) {
      return {
        diagnosis: {
          elementSelector,
          zIndex,
          numericZIndex,
          ...(reactSource ? { reactSource } : {}),
          stackingChain: [],
          trappedBy: null,
          rootCause: `${elementSelector} renders in the native CSS Top Layer (:modal / :popover-open), bypassing all ancestor stacking contexts.`,
          suggestedFix: 'No stacking context trap detected (Top Layer).',
        },
        trappedByElement: null,
        fixedCaptor: null,
      };
    }

    const stackingChain: StackingContextInfo[] = [];
    const chainElements: Element[] = [];
    let fixedCaptor: { info: StackingContextInfo; element: Element } | null = null;
    let cursor: Element | null = getComposedParent(el);

    while (cursor && cursor !== document.documentElement) {
      const ancStyle = scanCtx.getStyle(cursor);
      if (ancStyle) {
        const cursorParent = getComposedParent(cursor);
        const ancParentStyle = cursorParent ? scanCtx.getStyle(cursorParent) : null;
        const trigger = getStackingContextReason(cursor, ancStyle, ancParentStyle);
        if (trigger) {
          const isExemptRootIsolation =
            trigger.property === 'isolation' && matchesRootIsolationSelector(cursor);
          if (!isExemptRootIsolation) {
            const ancZ = readStyleProperty(ancStyle, 'z-index') || 'auto';
            const ancReactSource = scanCtx.getReact(cursor);
            const info: StackingContextInfo = {
              selector: scanCtx.getSelector(cursor),
              tagName: cursor.tagName.toLowerCase(),
              zIndex: ancZ,
              numericZIndex: parseNumericZIndex(ancZ),
              reason: trigger.reason,
              property: trigger.property,
              value: trigger.value,
              ...(ancReactSource ? { reactSource: ancReactSource } : {}),
            };
            stackingChain.push(info);
            chainElements.push(cursor);
            if (!fixedCaptor && FIXED_CAPTOR_PROPS.has(trigger.property)) {
              fixedCaptor = { info, element: cursor };
            }
          }
        }
      }
      cursor = getComposedParent(cursor);
    }

    const trappedBy = stackingChain[0] ?? null;
    const trappedByElement = chainElements[0] ?? null;
    const outerContextElement = chainElements[1] ?? null;

    if (!trappedBy) {
      return {
        diagnosis: {
          elementSelector,
          zIndex,
          numericZIndex,
          ...(reactSource ? { reactSource } : {}),
          stackingChain,
          trappedBy: null,
          rootCause: `${elementSelector} participates directly in the root stacking context (untrapped).`,
          suggestedFix: 'No stacking context trap detected.',
        },
        trappedByElement: null,
        fixedCaptor: null,
      };
    }

    const rootCause =
      trappedBy.numericZIndex === null
        ? `${elementSelector} (z-index: ${zIndex}) is trapped inside ${trappedBy.selector} because ${trappedBy.property}: ${trappedBy.value} establishes a new stacking context at z-index: auto.`
        : `${elementSelector} (z-index: ${zIndex}) is scoped inside ${trappedBy.selector} (z-index: ${trappedBy.zIndex}) and cannot stack above siblings outside ${trappedBy.selector}.`;

    return {
      diagnosis: {
        elementSelector,
        zIndex,
        numericZIndex,
        ...(reactSource ? { reactSource } : {}),
        stackingChain,
        trappedBy,
        rootCause,
        suggestedFix: buildStackingFix(trappedBy, zIndex, isFixed),
      },
      trappedByElement,
      fixedCaptor,
      outerContextElement,
    };
  };

  const diagnoseStackingContext = (el: Element): StackingDiagnosis =>
    diagnoseStackingContextDetailed(el).diagnosis;

  const rectsOverlap = (a: DOMRect | null, b: DOMRect | null): boolean => {
    // Unknown geometry is treated as overlapping (conservative: keep the finding).
    if (!a || !b) return true;
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  };

  /**
   * Looks for a visible element that participates in the same stacking context as `trapEl`
   * (the context enclosing the trap), paints ABOVE `trapEl` (higher effective z-index, or equal
   * z-index later in tree order), and overlaps `targetEl`. Such an element covers `targetEl` no
   * matter how large `targetEl`'s own z-index is, which is the user-visible symptom of a trap.
   * Returns the competitor, `null` if none exists, or `'unknown'` when the search budget ran out.
   */
  const findStackingCompetitor = (
    targetEl: Element,
    trapEl: Element,
    outerEl: Element | null,
    ctx: ScanContext,
  ): Element | null | 'unknown' => {
    const trapStyle = ctx.getStyle(trapEl);
    const trapZ = trapStyle
      ? (parseNumericZIndex(readStyleProperty(trapStyle, 'z-index')) ?? 0)
      : 0;
    const targetRect = ctx.getRect(targetEl);
    const searchRoot = outerEl ?? document.documentElement;
    if (!searchRoot) return 'unknown';

    const pushChildren = (stack: Element[], el: Element) => {
      const shadow = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
      const lists = shadow && shadow.children ? [el.children, shadow.children] : [el.children];
      for (const list of lists) {
        for (let i = list.length - 1; i >= 0; i--) {
          const child = list[i];
          if (child) stack.push(child);
        }
      }
    };

    const trapAncestors = new Set<Element>();
    for (let a = getComposedParent(trapEl); a; a = getComposedParent(a)) {
      trapAncestors.add(a);
      if (a === searchRoot) break;
    }

    const stack: Element[] = [];
    pushChildren(stack, searchRoot);
    let visited = 0;

    while (stack.length > 0) {
      const cand = stack.pop();
      if (!cand) continue;
      if (++visited > COMPETITOR_SEARCH_BUDGET) return 'unknown';
      if (cand === trapEl || isIgnoredElement(cand)) continue;

      const style = ctx.getStyle(cand);
      if (!style) continue;
      const display = readStyleProperty(style, 'display');
      if (display === 'none') continue;

      const isAncestorOfTrap = trapAncestors.has(cand);
      const candParent = getComposedParent(cand);
      const candParentStyle = candParent ? ctx.getStyle(candParent) : null;
      const trigger = getStackingContextReason(cand, style, candParentStyle);
      const position = readStyleProperty(style, 'position');
      const isPositioned = position !== '' && position !== 'static';

      if (!isAncestorOfTrap && (trigger || isPositioned) && isVisibleElement(cand, style, ctx)) {
        const candZ = parseNumericZIndex(readStyleProperty(style, 'z-index')) ?? 0;
        const isLaterInTree =
          typeof trapEl.compareDocumentPosition === 'function' &&
          (trapEl.compareDocumentPosition(cand) & 4) !== 0;
        const paintsAbove = candZ > trapZ || (candZ === trapZ && isLaterInTree);
        if (paintsAbove && rectsOverlap(ctx.getRect(cand), targetRect)) {
          return cand;
        }
      }

      // Descendants of a non-ancestor stacking context are painted atomically with it.
      if (trigger && !isAncestorOfTrap) continue;
      pushChildren(stack, cand);
    }

    return null;
  };

  const inspectStackingForElement = (
    el: Element,
    style: CSSStyleDeclaration,
    minZIndexThreshold: number,
    ctx: ScanContext,
    includeRefs: boolean,
  ): StackingIssue | null => {
    if (isTopLayerElement(el)) return null;

    const position = readStyleProperty(style, 'position');
    const isFixed = position === 'fixed';
    const zIndexRaw = readStyleProperty(style, 'z-index') || 'auto';
    const numericZIndex = parseNumericZIndex(zIndexRaw);
    const composedParent = getComposedParent(el);
    const parentStyle = composedParent ? ctx.getStyle(composedParent) : null;
    const parentDisplay = parentStyle ? readStyleProperty(parentStyle, 'display') : '';
    const participatesInStacking =
      (position !== '' && position !== 'static') || FLEX_OR_GRID_DISPLAYS.has(parentDisplay);

    const meetsZThreshold =
      participatesInStacking && numericZIndex !== null && numericZIndex >= minZIndexThreshold;

    if (!isFixed && !meetsZThreshold) return null;

    const detailed = diagnoseStackingContextDetailed(el, ctx);
    const { diagnosis, trappedByElement, fixedCaptor, outerContextElement } = detailed;

    // Always report position: fixed captured by transform/filter/backdrop-filter/perspective/contain/will-change.
    if (isFixed && fixedCaptor) {
      const trap =
        meetsZThreshold &&
        diagnosis.trappedBy &&
        (diagnosis.trappedBy.numericZIndex === null ||
          diagnosis.trappedBy.numericZIndex < (numericZIndex ?? 0))
          ? diagnosis.trappedBy
          : fixedCaptor.info;
      const trapEl =
        trap === diagnosis.trappedBy ? trappedByElement : fixedCaptor.element;

      const isCaptorTrap = FIXED_CAPTOR_PROPS.has(trap.property);
      const message = isCaptorTrap
        ? `${diagnosis.elementSelector} (position: fixed, z-index: ${zIndexRaw}) is captured inside ${trap.selector} (${trap.property}: ${trap.value}), breaking viewport fixed positioning.`
        : `${diagnosis.rootCause} Also captured by ${fixedCaptor.info.selector} (${fixedCaptor.info.property}: ${fixedCaptor.info.value}).`;

      const issue: StackingIssue = {
        type: 'stacking',
        severity: 'high',
        selector: diagnosis.elementSelector,
        zIndex: numericZIndex ?? 0,
        trappedBySelector: trap.selector,
        trappedByReason: trap.reason,
        trappedByProperty: trap.property,
        trappedByValue: trap.value,
        trappedByZIndex: trap.zIndex,
        stackingChain: diagnosis.stackingChain,
        ...(diagnosis.reactSource ? { reactSource: diagnosis.reactSource } : {}),
        ...(trap.reactSource ? { trappedByReactSource: trap.reactSource } : {}),
        message,
        suggestedFix: buildStackingFix(fixedCaptor.info, zIndexRaw, true),
      };
      if (includeRefs) {
        attachNonEnumerable(issue, 'elementRef', makeElementWeakRef(el));
        attachNonEnumerable(issue, 'trappedByElementRef', makeElementWeakRef(trapEl));
      }
      return issue;
    }

    if (!meetsZThreshold || numericZIndex === null) return null;

    const trap = diagnosis.trappedBy;
    if (!trap) return null;

    const isUnexpectedTrap =
      trap.numericZIndex === null || trap.numericZIndex < numericZIndex;
    if (!isUnexpectedTrap) return null;

    // Only a trap that actually loses to overlapping content outside its context is a visible bug.
    const competitor = trappedByElement
      ? findStackingCompetitor(el, trappedByElement, outerContextElement ?? null, ctx)
      : 'unknown';
    const isLatent = competitor === null;
    const competitorSelector =
      competitor && competitor !== 'unknown' ? ctx.getSelector(competitor) : undefined;

    const issue: StackingIssue = {
      type: 'stacking',
      severity: isLatent ? 'low' : 'medium',
      ...(competitorSelector ? { competitorSelector } : {}),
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
      message: isLatent
        ? `${diagnosis.rootCause} (Latent: no overlapping element outside ${trap.selector} currently paints above it.)`
        : competitorSelector
          ? `${diagnosis.rootCause} It is painted beneath ${competitorSelector}.`
          : diagnosis.rootCause,
      suggestedFix: diagnosis.suggestedFix,
    };
    if (includeRefs) {
      attachNonEnumerable(issue, 'elementRef', makeElementWeakRef(el));
      attachNonEnumerable(issue, 'trappedByElementRef', makeElementWeakRef(trappedByElement));
    }
    return issue;
  };

  const isAutoOrEmpty = (value: string): boolean => !value || value === 'auto';

  const parseExplicitPx = (value: string): number | null => {
    if (!value || value === 'auto' || value === 'none') return null;
    if (value.endsWith('px')) {
      const parsed = Number.parseFloat(value);
      return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
  };

  const readOverflowValues = (style: CSSStyleDeclaration) => {
    const overflow = readStyleProperty(style, 'overflow');
    const tokens = overflow ? overflow.split(/\s+/).filter(Boolean) : [];
    const tokenX = tokens[0] ?? '';
    const tokenY = tokens[1] ?? tokens[0] ?? '';
    const overflowX = readStyleProperty(style, 'overflow-x') || tokenX;
    const overflowY = readStyleProperty(style, 'overflow-y') || tokenY;
    return { overflow, overflowX, overflowY };
  };

  const inspectStickyForElement = (
    el: Element,
    style: CSSStyleDeclaration,
    ctx: ScanContext,
    includeRefs: boolean,
  ): StickyIssue[] => {
    if (readStyleProperty(style, 'position') !== 'sticky') return [];

    const issues: StickyIssue[] = [];
    const selector = ctx.getSelector(el);
    const reactSource = ctx.getReact(el);
    const elRef = includeRefs ? makeElementWeakRef(el) : undefined;

    const top = readStyleProperty(style, 'top');
    const bottom = readStyleProperty(style, 'bottom');
    const left = readStyleProperty(style, 'left');
    const right = readStyleProperty(style, 'right');

    const hasVerticalInset = !isAutoOrEmpty(top) || !isAutoOrEmpty(bottom);
    const hasHorizontalInset = !isAutoOrEmpty(left) || !isAutoOrEmpty(right);
    const isHorizontalOnly = hasHorizontalInset && !hasVerticalInset;

    // 1. Missing inset check
    if (!hasVerticalInset && !hasHorizontalInset) {
      const issue: StickyIssue = {
        type: 'sticky',
        selector,
        reason: 'missing-inset',
        ...(reactSource ? { reactSource } : {}),
        message: `${selector} has position: sticky but all insets (top, bottom, left, right) are auto.`,
        suggestedFix: `Add an explicit inset such as top: 0 (or bottom/left/right) on ${selector}.`,
      };
      if (elRef) attachNonEnumerable(issue, 'elementRef', elRef);
      issues.push(issue);
    }

    // 2. Ancestor overflow check (Note: `overflow: clip` does NOT break sticky!)
    let ancestor: Element | null = getComposedParent(el);
    while (ancestor && ancestor !== document.documentElement) {
      const ancStyle = ctx.getStyle(ancestor);
      if (ancStyle) {
        const { overflow, overflowX, overflowY } = readOverflowValues(ancStyle);

        // Check `hidden` first so browser-coerced `overflow-y: auto` from `overflow-x: hidden` blames `overflow-x: hidden`.
        let hiddenBlocker: { prop: string; val: string } | null = null;
        if (overflow === 'hidden') {
          hiddenBlocker = { prop: 'overflow', val: 'hidden' };
        } else if (overflowX === 'hidden') {
          hiddenBlocker = { prop: 'overflow-x', val: 'hidden' };
        } else if (overflowY === 'hidden') {
          hiddenBlocker = { prop: 'overflow-y', val: 'hidden' };
        }

        if (hiddenBlocker) {
          const blockingSelector = ctx.getSelector(ancestor);
          const blockingReactSource = ctx.getReact(ancestor);
          const issue: StickyIssue = {
            type: 'sticky',
            selector,
            reason: 'ancestor-overflow',
            blockingSelector,
            overflowProperty: hiddenBlocker.prop,
            overflowValue: hiddenBlocker.val,
            ...(reactSource ? { reactSource } : {}),
            ...(blockingReactSource ? { blockingReactSource } : {}),
            message: `${selector} (position: sticky) is blocked by ancestor ${blockingSelector} with ${hiddenBlocker.prop}: hidden, which creates an unscrollable container.`,
            suggestedFix: `Replace ${hiddenBlocker.prop}: hidden with ${hiddenBlocker.prop}: clip (if only clipping visuals) or remove overflow from ${blockingSelector}.`,
          };
          if (elRef) attachNonEnumerable(issue, 'elementRef', elRef);
          if (includeRefs) {
            attachNonEnumerable(issue, 'blockingElementRef', makeElementWeakRef(ancestor));
          }
          issues.push(issue);
          break;
        }

        // Next check `auto` / `scroll` (do NOT falsely flag intentional scrollable containers!).
        const hasScrollableAuto =
          OVERFLOW_SCROLL_VALUES.has(overflowX) ||
          OVERFLOW_SCROLL_VALUES.has(overflowY) ||
          OVERFLOW_SCROLL_VALUES.has(overflow);

        if (hasScrollableAuto) {
          const canScrollY =
            ancestor.clientHeight > 0 && ancestor.scrollHeight > ancestor.clientHeight + 1;
          const canScrollX =
            ancestor.clientWidth > 0 && ancestor.scrollWidth > ancestor.clientWidth + 1;

          const worksInContainer = isHorizontalOnly
            ? canScrollX
            : hasVerticalInset
              ? canScrollY
              : canScrollY || canScrollX;

          if (worksInContainer) {
            // Sticky attaches cleanly to this intentional scroll container; stop walking.
            break;
          }

          const scrollBlocker =
            OVERFLOW_SCROLL_VALUES.has(overflow)
              ? { prop: 'overflow', val: overflow }
              : isHorizontalOnly && OVERFLOW_SCROLL_VALUES.has(overflowX)
                ? { prop: 'overflow-x', val: overflowX }
                : OVERFLOW_SCROLL_VALUES.has(overflowY)
                  ? { prop: 'overflow-y', val: overflowY }
                  : { prop: 'overflow-x', val: overflowX };

          const blockingSelector = ctx.getSelector(ancestor);
          const blockingReactSource = ctx.getReact(ancestor);
          const issue: StickyIssue = {
            type: 'sticky',
            selector,
            reason: 'ancestor-overflow',
            blockingSelector,
            overflowProperty: scrollBlocker.prop,
            overflowValue: scrollBlocker.val,
            ...(reactSource ? { reactSource } : {}),
            ...(blockingReactSource ? { blockingReactSource } : {}),
            message: `${selector} (position: sticky) is scoped to ancestor ${blockingSelector} (${scrollBlocker.prop}: ${scrollBlocker.val}) with no scroll room along the sticky axis.`,
            suggestedFix: `Remove ${scrollBlocker.prop}: ${scrollBlocker.val} from ${blockingSelector} (or use overflow: clip) if ${selector} is meant to stick to the viewport scroll.`,
          };
          if (elRef) attachNonEnumerable(issue, 'elementRef', elRef);
          if (includeRefs) {
            attachNonEnumerable(issue, 'blockingElementRef', makeElementWeakRef(ancestor));
          }
          issues.push(issue);
          break;
        }
      }
      ancestor = getComposedParent(ancestor);
    }

    // 3. Axis-aware no-scroll-room check inside direct parent container
    const parent = getComposedParent(el);
    if (parent && parent !== document.documentElement && parent !== document.body) {
      const stickyRect = ctx.getRect(el);
      const parentRect = ctx.getRect(parent);
      const parentStyle = ctx.getStyle(parent);

      if (stickyRect && parentRect) {
        const hasMeasuredVert = parentRect.height > 0 || stickyRect.height > 0;
        const explicitParentHeight = parentStyle
          ? parseExplicitPx(readStyleProperty(parentStyle, 'height'))
          : null;
        const explicitStickyHeight = parseExplicitPx(readStyleProperty(style, 'height'));
        const parentHeight = hasMeasuredVert ? parentRect.height : (explicitParentHeight ?? 0);
        const stickyHeight = hasMeasuredVert ? stickyRect.height : (explicitStickyHeight ?? 0);
        const canCheckVert =
          hasMeasuredVert || (explicitParentHeight !== null && explicitStickyHeight !== null);
        const noVertRoom = canCheckVert && parentHeight > 0 && parentHeight <= stickyHeight + 1;

        const hasMeasuredHoriz = parentRect.width > 0 || stickyRect.width > 0;
        const explicitParentWidth = parentStyle
          ? parseExplicitPx(readStyleProperty(parentStyle, 'width'))
          : null;
        const explicitStickyWidth = parseExplicitPx(readStyleProperty(style, 'width'));
        const parentWidth = hasMeasuredHoriz ? parentRect.width : (explicitParentWidth ?? 0);
        const stickyWidth = hasMeasuredHoriz ? stickyRect.width : (explicitStickyWidth ?? 0);
        const canCheckHoriz =
          hasMeasuredHoriz || (explicitParentWidth !== null && explicitStickyWidth !== null);
        const noHorizRoom = canCheckHoriz && parentWidth > 0 && parentWidth <= stickyWidth + 1;

        const failedAxis = isHorizontalOnly
          ? noHorizRoom
          : hasVerticalInset && hasHorizontalInset
            ? noVertRoom && noHorizRoom
            : noVertRoom;

        if (failedAxis) {
          const parentSelector = ctx.getSelector(parent);
          const dimLabel = isHorizontalOnly
            ? `${Math.round(stickyWidth)}px wide vs ${Math.round(parentWidth)}px`
            : `${Math.round(stickyHeight)}px tall vs ${Math.round(parentHeight)}px`;
          const issue: StickyIssue = {
            type: 'sticky',
            selector,
            reason: 'no-scroll-room',
            blockingSelector: parentSelector,
            ...(reactSource ? { reactSource } : {}),
            message: `${selector} (${dimLabel}) fills its parent ${parentSelector}, leaving zero scroll room to stick.`,
            suggestedFix: `Ensure ${parentSelector} is ${isHorizontalOnly ? 'wider' : 'taller'} than ${selector} (or avoid stretch alignment on ${selector} inside a flex/grid container).`,
          };
          if (elRef) attachNonEnumerable(issue, 'elementRef', elRef);
          if (includeRefs) {
            attachNonEnumerable(issue, 'blockingElementRef', makeElementWeakRef(parent));
          }
          issues.push(issue);
        }
      }
    }

    return issues;
  };

  const isClippedByAncestor = (
    el: Element,
    viewportWidth: number,
    tolerance: number,
    ctx: ScanContext,
  ): boolean => {
    let ancestor: Element | null = getComposedParent(el);

    while (ancestor) {
      const style = ctx.getStyle(ancestor);
      if (style) {
        const { overflowX } = readOverflowValues(style);
        if (ancestor === document.documentElement) {
          if (ROOT_CLIP_VALUES.has(overflowX)) {
            return true;
          }
          break;
        }
        if (HORIZONTAL_CLIP_VALUES.has(overflowX)) {
          const ancRect = ctx.getRect(ancestor);
          if (ancRect) {
            const scrollX = window.scrollX || window.pageXOffset || 0;
            const ancPos = readStyleProperty(style, 'position');
            const offset = ancPos === 'fixed' ? 0 : scrollX;
            const ancLeft = ancRect.left + offset;
            const ancRight = ancRect.right + offset;
            if (ancRight <= viewportWidth + tolerance && ancLeft >= -tolerance) {
              return true;
            }
          }
        }
      }
      ancestor = getComposedParent(ancestor);
    }

    return false;
  };

  const inspectOverflowForElement = (
    el: Element,
    style: CSSStyleDeclaration,
    viewportWidth: number,
    tolerance: number,
    ctx: ScanContext,
    flaggedOverflows: WeakMap<Element, number>,
    includeRefs: boolean,
  ): OverflowIssue | null => {
    if (viewportWidth <= 0) return null;

    const rect = ctx.getRect(el);
    if (!rect || (rect.width <= 0 && rect.height <= 0)) return null;

    const scrollX = window.scrollX || window.pageXOffset || 0;
    const position = readStyleProperty(style, 'position');
    const offset = position === 'fixed' ? 0 : scrollX;

    const docLeft = rect.left + offset;
    const docRight = rect.right + offset;

    const rightOverflow = docRight - viewportWidth;
    const leftOverflow = -docLeft;
    const exceedsRight = rightOverflow > tolerance;
    const exceedsLeft = leftOverflow > tolerance;

    if (!exceedsRight && !exceedsLeft) return null;
    if (isClippedByAncestor(el, viewportWidth, tolerance, ctx)) return null;

    const overflowPx = Math.round(Math.max(rightOverflow, leftOverflow));

    // Deduplicate ancestor/descendant spam when an already-flagged ancestor accounts for the overflow.
    let anc: Element | null = getComposedParent(el);
    while (anc && anc !== document.documentElement && anc !== document.body) {
      const ancOverflow = flaggedOverflows.get(anc);
      if (ancOverflow !== undefined && overflowPx <= ancOverflow + tolerance) {
        return null;
      }
      anc = getComposedParent(anc);
    }

    flaggedOverflows.set(el, overflowPx);

    const direction: OverflowIssue['direction'] =
      exceedsRight && exceedsLeft ? 'both' : exceedsRight ? 'right' : 'left';

    const selector = ctx.getSelector(el);
    const reactSource = ctx.getReact(el);

    const issue: OverflowIssue = {
      type: 'overflow',
      selector,
      overflowPx,
      direction,
      rect: {
        left: Math.round(docLeft),
        right: Math.round(docRight),
        width: Math.round(rect.width),
      },
      viewportWidth,
      ...(reactSource ? { reactSource } : {}),
      message: `${selector} overflows the ${viewportWidth}px viewport by +${overflowPx}px on the ${direction} edge.`,
      suggestedFix: `Constrain width (max-width: 100%, min-width: 0 on flex/grid item) or fix horizontal offset on ${selector}.`,
    };
    if (includeRefs) {
      attachNonEnumerable(issue, 'elementRef', makeElementWeakRef(el));
    }
    return issue;
  };

  /**
   * Core Web Vitals max session window CLS scoring:
   * sessions have <= 1000ms gap between shifts and <= 5000ms total span.
   */
  const computeClsScore = (
    entries: ReadonlyArray<{ value: number; startTime: number }>,
  ): number => {
    if (entries.length === 0) return 0;

    const sorted = [...entries].sort((a, b) => a.startTime - b.startTime);
    let maxSessionValue = 0;
    let sessionValue = 0;
    let sessionFirstTime = 0;
    let sessionLastTime = 0;

    for (const entry of sorted) {
      if (entry.value <= 0) continue;
      if (
        sessionValue > 0 &&
        entry.startTime - sessionLastTime < 1000 &&
        entry.startTime - sessionFirstTime < 5000
      ) {
        sessionValue += entry.value;
        sessionLastTime = entry.startTime;
      } else {
        sessionValue = entry.value;
        sessionFirstTime = entry.startTime;
        sessionLastTime = entry.startTime;
      }
      if (sessionValue > maxSessionValue) {
        maxSessionValue = sessionValue;
      }
    }

    return Number(maxSessionValue.toFixed(4));
  };

  const toRectSnapshot = (rect?: DOMRectReadOnly): ClsRectSnapshot => {
    if (!rect) return { x: 0, y: 0, width: 0, height: 0 };
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  };

  const formatClsEntry = (
    entry: RawLayoutShiftEntry,
    ctx: ScanContext,
    includeRefs: boolean,
  ): ClsIssue | null => {
    if (entry.hadRecentInput) return null;
    const value = typeof entry.value === 'number' ? entry.value : 0;
    if (value <= 0) return null;

    const rawSources = Array.isArray(entry.sources) ? entry.sources : [];
    const sources: ClsSourceInfo[] = [];
    let ignoredCount = 0;

    for (const src of rawSources) {
      const node = src.node;
      if (typeof Element !== 'undefined' && node instanceof Element && isIgnoredElement(node)) {
        ignoredCount++;
        continue;
      }

      const previousRect = toRectSnapshot(src.previousRect);
      const currentRect = toRectSnapshot(src.currentRect);
      const isEl = typeof Element !== 'undefined' && node instanceof Element;
      const selector = isEl ? ctx.getSelector(node) : 'unknown';
      const reactSource = isEl ? ctx.getReact(node) : undefined;

      const sourceInfo: ClsSourceInfo = {
        selector,
        previousRect,
        currentRect,
        dx: currentRect.x - previousRect.x,
        dy: currentRect.y - previousRect.y,
        ...(reactSource ? { reactSource } : {}),
      };
      if (includeRefs && isEl) {
        attachNonEnumerable(sourceInfo, 'elementRef', makeElementWeakRef(node));
      }
      sources.push(sourceInfo);
    }

    if (rawSources.length > 0 && ignoredCount === rawSources.length) {
      return null;
    }

    const primary = sources[0];
    const vectorSummary = primary
      ? ` (${primary.selector} shifted dx=${primary.dx}px, dy=${primary.dy}px)`
      : '';

    return {
      type: 'cls',
      value: Number(value.toFixed(4)),
      startTime: Math.round(entry.startTime),
      hadRecentInput: false,
      sources,
      message: `Layout shift score ${value.toFixed(4)}${vectorSummary}.`,
      suggestedFix: primary
        ? `Reserve explicit width/height or min-height above ${primary.selector} (e.g. aspect-ratio or skeleton placeholder) before content/images load.`
        : 'Reserve explicit dimensions on async-loaded media, banners, and fonts to prevent layout shifts.',
    };
  };

  const scanLayoutSync = (
    options: LayoutScanOptions = {},
    clsHistory: ClsIssue[] = [],
    includeRefs = true,
  ): LayoutReport => {
    if (!isBrowser()) {
      return {
        url: 'ssr',
        timestamp: Date.now(),
        viewport: { width: 0, height: 0 },
        clsTotal: 0,
        cls: [],
        overflow: [],
        sticky: [],
        stacking: [],
        totalIssues: 0,
      };
    }

    const root = options.root ?? document;
    const overflowTolerance = options.overflowTolerance ?? 1;
    const minZIndexThreshold = options.minZIndexThreshold ?? 50;
    const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;

    const viewportWidth =
      document.documentElement?.clientWidth || window.innerWidth || 0;
    const viewportHeight =
      document.documentElement?.clientHeight || window.innerHeight || 0;

    const ctx = createScanContext();
    const flaggedOverflows = new WeakMap<Element, number>();

    const overflow: OverflowIssue[] = [];
    const sticky: StickyIssue[] = [];
    const stacking: StackingIssue[] = [];

    walkElements(root, maxDepth, (el) => {
      if (el === document.documentElement || el === document.body) return;

      const style = ctx.getStyle(el);
      if (!style || !isVisibleElement(el, style, ctx)) return;

      const ovIssue = inspectOverflowForElement(
        el,
        style,
        viewportWidth,
        overflowTolerance,
        ctx,
        flaggedOverflows,
        includeRefs,
      );
      if (ovIssue) overflow.push(ovIssue);

      const stickyIssues = inspectStickyForElement(el, style, ctx, includeRefs);
      for (const sIssue of stickyIssues) sticky.push(sIssue);

      const stackingIssue = inspectStackingForElement(
        el,
        style,
        minZIndexThreshold,
        ctx,
        includeRefs,
      );
      if (stackingIssue) stacking.push(stackingIssue);
    });

    const clsTotal = computeClsScore(clsHistory);

    return {
      url: window.location?.href ?? 'about:blank',
      timestamp: Date.now(),
      viewport: { width: viewportWidth, height: viewportHeight },
      clsTotal,
      cls: [...clsHistory],
      overflow,
      sticky,
      stacking,
      totalIssues:
        overflow.length + sticky.length + stacking.length + clsHistory.length,
    };
  };

  const findOverflowElements = (
    root: Element | Document = document,
    tolerance = 1,
    maxDepth = DEFAULT_MAX_DEPTH,
  ): OverflowIssue[] => {
    if (!isBrowser()) return [];
    const viewportWidth =
      document.documentElement?.clientWidth || window.innerWidth || 0;
    if (viewportWidth <= 0) return [];

    const ctx = createScanContext();
    const flaggedOverflows = new WeakMap<Element, number>();
    const issues: OverflowIssue[] = [];

    walkElements(root, maxDepth, (el) => {
      if (el === document.documentElement || el === document.body) return;
      const style = ctx.getStyle(el);
      if (!style || !isVisibleElement(el, style, ctx)) return;
      const issue = inspectOverflowForElement(
        el,
        style,
        viewportWidth,
        tolerance,
        ctx,
        flaggedOverflows,
        true,
      );
      if (issue) issues.push(issue);
    });

    return issues;
  };

  const findBrokenSticky = (
    root: Element | Document = document,
    maxDepth = DEFAULT_MAX_DEPTH,
  ): StickyIssue[] => {
    if (!isBrowser()) return [];

    const ctx = createScanContext();
    const issues: StickyIssue[] = [];

    walkElements(root, maxDepth, (el) => {
      const style = ctx.getStyle(el);
      if (!style || !isVisibleElement(el, style, ctx)) return;
      const found = inspectStickyForElement(el, style, ctx, true);
      for (const item of found) issues.push(item);
    });

    return issues;
  };

  const findTrappedZIndexElements = (
    root: Element | Document = document,
    maxDepth = DEFAULT_MAX_DEPTH,
    minZIndexThreshold = 50,
  ): StackingIssue[] => {
    if (!isBrowser()) return [];

    const ctx = createScanContext();
    const issues: StackingIssue[] = [];

    walkElements(root, maxDepth, (el) => {
      if (el === document.documentElement || el === document.body) return;
      const style = ctx.getStyle(el);
      if (!style || !isVisibleElement(el, style, ctx)) return;
      const issue = inspectStackingForElement(el, style, minZIndexThreshold, ctx, true);
      if (issue) issues.push(issue);
    });

    return issues;
  };

  const nextFrame = (): Promise<void> =>
    new Promise((resolve) => {
      if (typeof requestAnimationFrame === 'function') {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const timer = setTimeout(finish, 60);
        requestAnimationFrame(() => {
          clearTimeout(timer);
          finish();
        });
      } else {
        setTimeout(resolve, 0);
      }
    });

  /**
   * Collects real Chromium CLS entries via `PerformanceObserver({ type: 'layout-shift', buffered: true })`
   * across optional `waitForClsMs` + double `requestAnimationFrame`, falling back to
   * `performance.getEntriesByType('layout-shift')` only when `PerformanceObserver` is unavailable.
   */
  const auditPageInBrowser = async (input: PageAuditInput): Promise<LayoutReport> => {
    if (!isBrowser()) {
      return scanLayoutSync({}, [], false);
    }

    const collectedRaw: RawLayoutShiftEntry[] = [];
    const seenEntries = new Set<object>();
    let observer: PerformanceObserver | null = null;
    let usedObserver = false;

    const pushEntry = (raw: RawLayoutShiftEntry) => {
      if (raw && typeof raw === 'object' && !seenEntries.has(raw)) {
        seenEntries.add(raw);
        collectedRaw.push(raw);
      }
    };

    const canObserveLayoutShift =
      typeof PerformanceObserver !== 'undefined' &&
      (!Array.isArray(PerformanceObserver.supportedEntryTypes) ||
        PerformanceObserver.supportedEntryTypes.includes('layout-shift'));

    if (canObserveLayoutShift) {
      try {
        observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            pushEntry(entry as RawLayoutShiftEntry);
          }
        });
        observer.observe({ type: 'layout-shift', buffered: true });
        usedObserver = true;
      } catch {
        observer = null;
        usedObserver = false;
      }
    }

    try {
      if (input.waitForClsMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, input.waitForClsMs));
      }
      await nextFrame();
      await nextFrame();

      if (observer && typeof observer.takeRecords === 'function') {
        try {
          for (const entry of observer.takeRecords()) {
            pushEntry(entry as RawLayoutShiftEntry);
          }
        } catch {
          // Ignore takeRecords errors
        }
      }
    } finally {
      if (observer) {
        try {
          observer.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      }
    }

    // Fallback for test environments where PerformanceObserver is unavailable/unmocked
    if (
      (!usedObserver || collectedRaw.length === 0) &&
      typeof performance !== 'undefined' &&
      typeof performance.getEntriesByType === 'function'
    ) {
      try {
        const legacyEntries = performance.getEntriesByType('layout-shift') as RawLayoutShiftEntry[];
        for (const entry of legacyEntries) {
          pushEntry(entry);
        }
      } catch {
        // Ignore
      }
    }

    const clsCtx = createScanContext();
    const clsIssues: ClsIssue[] = [];
    for (const entry of collectedRaw) {
      const formatted = formatClsEntry(entry, clsCtx, false);
      if (formatted) clsIssues.push(formatted);
    }

    return scanLayoutSync(
      {
        overflowTolerance: input.overflowTolerance,
        minZIndexThreshold: input.minZIndexThreshold,
        maxDepth: input.maxDepth,
      },
      clsIssues,
      false,
    );
  };

  return {
    isBrowser,
    isIgnoredElement,
    getSafeComputedStyle,
    readStyleProperty,
    isVisibleElement: (el: Element, style?: CSSStyleDeclaration | null) =>
      isVisibleElement(el, style),
    getSelectorPath,
    walkElements,
    extractReactSource,
    parseNumericZIndex,
    getStackingContextReason,
    diagnoseStackingContext,
    diagnoseStackingContextDetailed,
    findTrappedZIndexElements,
    findBrokenSticky,
    findOverflowElements,
    computeClsScore,
    formatClsEntry,
    createScanContext,
    scanLayoutSync,
    auditPageInBrowser,
  };
}

export const layoutEngine = createLayoutEngine();
