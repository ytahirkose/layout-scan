import type {
  ClsIssue,
  ClsRectSnapshot,
  ClsSourceInfo,
  ContrastIssue,
  LayoutReport,
  LayoutScanOptions,
  OverflowIssue,
  ReactSourceInfo,
  StackingContextInfo,
  StackingDiagnosis,
  StackingIssue,
  StickyIssue,
  TouchTargetIssue,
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
  checkTouchTargets?: boolean;
  checkContrast?: boolean;
  minTouchTargetPx?: number;
  /** Extra CSS selectors whose matching elements (and subtrees) are skipped, like `data-layout-scan-ignore`. */
  ignoreSelectors?: string[];
}

export interface DetailedStackingDiagnosis {
  diagnosis: StackingDiagnosis;
  trappedByElement: Element | null;
  fixedCaptor: { info: StackingContextInfo; element: Element } | null;
  /** Elements of `diagnosis.stackingChain`, innermost first. */
  chainElements?: Element[];
  /** Top-layer ancestor (open modal dialog or popover) at which the chain ends. */
  topLayerRoot?: Element | null;
}

/** @internal Sibling statistics of one parent node, used to build short unique selectors. */
export interface SiblingIndex {
  tagCounts: Map<string, number>;
  signatureCounts: Map<string, number>;
  positions: Map<Element, number>;
}

/** @internal Per-scan cache of sibling statistics, keyed by parent node (avoids O(n^2) selector builds). */
export type SiblingCache = WeakMap<Node, SiblingIndex>;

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
 * IMPORTANT: this module is bundled into a standalone script (`scripts/engine-source.mjs`) that runs
 * inside the audited page through Playwright `page.evaluate` or CDP `Runtime.evaluate`. Keep it free
 * of runtime imports from Node-only or package code; type-only imports are fine.
 */
export function createLayoutEngine() {
  const DEFAULT_MAX_DEPTH = 200;
  const WCAG_AA_TOUCH_TARGET_PX = 24;
  const DEFAULT_MOBILE_TOUCH_TARGET_PX = 44;
  const MOBILE_TABLET_MAX_WIDTH = 1024;
  const MAX_CROWDING_INTERACTIVE_COUNT = 2000;
  const INTERACTIVE_SELECTOR =
    'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])';
  const SKIP_CONTRAST_TAGS = new Set(['OPTION', 'OPTGROUP', 'INPUT', 'SELECT', 'TEXTAREA', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'IFRAME', 'HR', 'BR']);

  // Compact CSS Color 4 named color table (lowercase name -> 6-digit hex).
  const NAMED_COLORS: Record<string, string> = Object.create(null);
  const NAMED_COLOR_PAIRS =
    'aliceblue:f0f8ff|antiquewhite:faebd7|aqua:00ffff|aquamarine:7fffd4|azure:f0ffff|beige:f5f5dc|bisque:ffe4c4|black:000000|blanchedalmond:ffebcd|blue:0000ff|blueviolet:8a2be2|brown:a52a2a|burlywood:deb887|cadetblue:5f9ea0|chartreuse:7fff00|chocolate:d2691e|coral:ff7f50|cornflowerblue:6495ed|cornsilk:fff8dc|crimson:dc143c|cyan:00ffff|darkblue:00008b|darkcyan:008b8b|darkgoldenrod:b8860b|darkgray:a9a9a9|darkgreen:006400|darkgrey:a9a9a9|darkkhaki:bdb76b|darkmagenta:8b008b|darkolivegreen:556b2f|darkorange:ff8c00|darkorchid:9932cc|darkred:8b0000|darksalmon:e9967a|darkseagreen:8fbc8f|darkslateblue:483d8b|darkslategray:2f4f4f|darkslategrey:2f4f4f|darkturquoise:00ced1|darkviolet:9400d3|deeppink:ff1493|deepskyblue:00bfff|dimgray:696969|dimgrey:696969|dodgerblue:1e90ff|firebrick:b22222|floralwhite:fffaf0|forestgreen:228b22|fuchsia:ff00ff|gainsboro:dcdcdc|ghostwhite:f8f8ff|gold:ffd700|goldenrod:daa520|gray:808080|green:008000|greenyellow:adff2f|grey:808080|honeydew:f0fff0|hotpink:ff69b4|indianred:cd5c5c|indigo:4b0082|ivory:fffff0|khaki:f0e68c|lavender:e6e6fa|lavenderblush:fff0f5|lawngreen:7cfc00|lemonchiffon:fffacd|lightblue:add8e6|lightcoral:f08080|lightcyan:e0ffff|lightgoldenrodyellow:fafad2|lightgray:d3d3d3|lightgreen:90ee90|lightgrey:d3d3d3|lightpink:ffb6c1|lightsalmon:ffa07a|lightseagreen:20b2aa|lightskyblue:87cefa|lightslategray:778899|lightslategrey:778899|lightsteelblue:b0c4de|lightyellow:ffffe0|lime:00ff00|limegreen:32cd32|linen:faf0e6|magenta:ff00ff|maroon:800000|mediumaquamarine:66cdaa|mediumblue:0000cd|mediumorchid:ba55d3|mediumpurple:9370db|mediumseagreen:3cb371|mediumslateblue:7b68ee|mediumspringgreen:00fa9a|mediumturquoise:48d1cc|mediumvioletred:c71585|midnightblue:191970|mintcream:f5fffa|mistyrose:ffe4e1|moccasin:ffe4b5|navajowhite:ffdead|navy:000080|oldlace:fdf5e6|olive:808000|olivedrab:6b8e23|orange:ffa500|orangered:ff4500|orchid:da70d6|palegoldenrod:eee8aa|palegreen:98fb98|paleturquoise:afeeee|palevioletred:db7093|papayawhip:ffefd5|peachpuff:ffdab9|peru:cd853f|pink:ffc0cb|plum:dda0dd|powderblue:b0e0e6|purple:800080|rebeccapurple:663399|red:ff0000|rosybrown:bc8f8f|royalblue:4169e1|saddlebrown:8b4513|salmon:fa8072|sandybrown:f4a460|seagreen:2e8b57|seashell:fff5ee|sienna:a0522d|silver:c0c0c0|skyblue:87ceeb|slateblue:6a5acd|slategray:708090|slategrey:708090|snow:fffafa|springgreen:00ff7f|steelblue:4682b4|tan:d2b48c|teal:008080|thistle:d8bfd8|tomato:ff6347|turquoise:40e0d0|violet:ee82ee|wheat:f5deb3|white:ffffff|whitesmoke:f5f5f5|yellow:ffff00|yellowgreen:9acd32';
  for (const entry of NAMED_COLOR_PAIRS.split('|')) {
    const sep = entry.indexOf(':');
    if (sep !== -1) {
      NAMED_COLORS[entry.slice(0, sep)] = entry.slice(sep + 1);
    }
  }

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

  const TABLE_PART_DISPLAYS = new Set([
    'table-row',
    'table-row-group',
    'table-header-group',
    'table-footer-group',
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
    { props: ['offset-path'], displayProp: 'offset-path', reason: 'offset-path creates a stacking context' },
  ];

  /** These do not apply to non-replaced inline boxes (`<span style="transform: ...">` does nothing). */
  const TRANSFORM_PROPS = new Set(['transform', 'translate', 'scale', 'rotate', 'perspective', 'offset-path']);
  const REPLACED_TAGS = new Set(['IMG', 'VIDEO', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'AUDIO', 'SVG', 'INPUT']);
  const CONTENT_VISIBILITY_CONTAINED = new Set(['auto', 'hidden']);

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
    'offset-path',
    'content-visibility',
    'transform-style',
  ]);

  const ROOT_ISOLATION_SELECTOR =
    '#__next, #root, #app, [data-radix-portal], [data-overlay-container]';

  const CONTAIN_STACKING_RE = /\b(layout|paint|strict|content)\b/i;
  const PAINT_CONTAINMENT_RE = /\b(paint|strict|content)\b/i;
  const WILL_CHANGE_STACKING_RE =
    /(?:^|[\s,])(?:-webkit-)?(transform|transform-style|opacity|filter|backdrop-filter|z-index|position|perspective|clip-path|mask|mask-image|mix-blend-mode|isolation|translate|scale|rotate|offset-path|contain)(?=[\s,]|$)/i;
  const WILL_CHANGE_POSITION_RE = /(?:^|[\s,])position(?=[\s,]|$)/i;
  /** `will-change` values that make an element the containing block of fixed descendants. */
  const WILL_CHANGE_CAPTOR_RE =
    /(?:^|[\s,])(?:-webkit-)?(transform|transform-style|translate|scale|rotate|perspective|offset-path|filter|backdrop-filter|contain)(?=[\s,]|$)/i;
  /** The subset that also works on non-replaced inline boxes. */
  const WILL_CHANGE_INLINE_CAPTOR_RE = /(?:^|[\s,])(?:-webkit-)?(filter|backdrop-filter)(?=[\s,]|$)/i;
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
    if (node?.nodeType !== 11) return null;
    const host = (node as ShadowRoot).host;
    return host && host.nodeType === 1 ? host : null;
  };

  /** Flat-tree-ish parent: `parentElement`, or the shadow host for top-level shadow children. */
  const getComposedParent = (el: Element): Element | null => {
    if (el.parentElement) return el.parentElement;
    return getShadowHost(el.parentNode);
  };

  // Combined `ignoreSelectors` for the scan currently running (set by `withIgnoreSelectors`).
  let activeIgnoreSelector: string | null = null;

  /**
   * Validates and joins user-supplied ignore selectors. Throws a descriptive error for invalid
   * selectors instead of silently ignoring them (a typo would otherwise hide nothing).
   */
  const compileIgnoreSelectors = (selectors: readonly string[] | undefined): string | null => {
    if (!Array.isArray(selectors)) return null;
    const cleaned = selectors
      .filter((sel): sel is string => typeof sel === 'string')
      .map((sel) => sel.trim())
      .filter(Boolean);
    if (cleaned.length === 0) return null;
    for (const sel of cleaned) {
      try {
        document.createDocumentFragment().querySelector(sel);
      } catch {
        throw new Error(`[layout-scan] Invalid ignore selector: ${JSON.stringify(sel)}`);
      }
    }
    return cleaned.join(', ');
  };

  const withIgnoreSelectors = <T>(selectors: readonly string[] | undefined, run: () => T): T => {
    const previous = activeIgnoreSelector;
    activeIgnoreSelector = compileIgnoreSelectors(selectors) ?? previous;
    try {
      return run();
    } finally {
      activeIgnoreSelector = previous;
    }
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
      if (activeIgnoreSelector && typeof node.closest === 'function') {
        try {
          if (node.closest(activeIgnoreSelector)) return true;
        } catch {
          // Validated up front; ignore engines that reject a selector at match time.
        }
      }
      const rootNode: Node | null =
        typeof node.getRootNode === 'function' ? node.getRootNode() : null;
      const host = getShadowHost(rootNode);
      if (!host || host === node) break;
      node = host;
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


  const classSignature = (tagName: string, classList: readonly string[]): string =>
    `${tagName}|${classList.join(' ')}`;

  const buildSiblingIndex = (container: ParentNode & Node): SiblingIndex => {
    const tagCounts = new Map<string, number>();
    const signatureCounts = new Map<string, number>();
    const positions = new Map<Element, number>();
    const children = container.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child) continue;
      const tagCount = (tagCounts.get(child.tagName) ?? 0) + 1;
      tagCounts.set(child.tagName, tagCount);
      positions.set(child, tagCount);
      const sig = classSignature(child.tagName, getClassPrefix(child));
      signatureCounts.set(sig, (signatureCounts.get(sig) ?? 0) + 1);
    }
    return { tagCounts, signatureCounts, positions };
  };

  const getSelectorPath = (
    el: Element | null | undefined,
    shadowHops = 0,
    siblingCache?: SiblingCache,
  ): string => {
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
        let index = siblingCache?.get(siblingContainer);
        if (!index) {
          index = buildSiblingIndex(siblingContainer);
          siblingCache?.set(siblingContainer, index);
        }
        const hasDuplicateSiblingSegment =
          classList.length === 0
            ? (index.tagCounts.get(current.tagName) ?? 0) > 1
            : (index.signatureCounts.get(classSignature(current.tagName, classList)) ?? 0) > 1;

        if (hasDuplicateSiblingSegment) {
          segment += `:nth-of-type(${index.positions.get(current) ?? 1})`;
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
      return `${getSelectorPath(host, shadowHops + 1, siblingCache)} >>> ${localPath}`;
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

      if (target.length > 2048) continue;
      const lastColon = target.lastIndexOf(':');
      if (lastColon <= 0) continue;
      const secondLastColon = target.lastIndexOf(':', lastColon - 1);
      if (secondLastColon <= 0) continue;
      const colStr = target.slice(lastColon + 1);
      const lineStr = target.slice(secondLastColon + 1, lastColon);
      if (!/^\d+$/.test(lineStr) || !/^\d+$/.test(colStr)) continue;

      const rawFile = target.slice(0, secondLastColon);
      const lineNumber = Number.parseInt(lineStr, 10);
      const columnNumber = Number.parseInt(colStr, 10);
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

  // React fiber data lives on page-controlled DOM objects: any script on the audited page can
  // forge it. Never trust its types or contents (newlines would inject lines into agent/CI logs).
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters to remove
  const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

  const sanitizePageText = (value: unknown, maxLength: number): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const cleaned = value.replace(UNSAFE_TEXT_RE, ' ').trim();
    if (!cleaned) return undefined;
    return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 3)}...` : cleaned;
  };

  const sanitizePositiveInt = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 10_000_000
      ? Math.floor(value)
      : undefined;

  const sanitizeReactSource = (
    source: ReactSourceInfo | undefined,
  ): ReactSourceInfo | undefined => {
    if (!source) return undefined;
    const componentName = sanitizePageText(source.componentName, 120) ?? 'UnknownComponent';
    const fileName = sanitizePageText(source.fileName, 512);
    const lineNumber = fileName ? sanitizePositiveInt(source.lineNumber) : undefined;
    const columnNumber = fileName ? sanitizePositiveInt(source.columnNumber) : undefined;
    return {
      componentName,
      ...(fileName ? { fileName } : {}),
      ...(lineNumber !== undefined ? { lineNumber } : {}),
      ...(columnNumber !== undefined ? { columnNumber } : {}),
    };
  };

  const extractReactSource = (
    el: Element | null | undefined,
  ): ReactSourceInfo | undefined => {
    try {
      return sanitizeReactSource(extractReactSourceRaw(el));
    } catch {
      // Hostile getters / proxies on fiber objects must never break a scan.
      return undefined;
    }
  };

  const extractReactSourceRaw = (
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
    const siblingCache: SiblingCache = new WeakMap();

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
      const sel = getSelectorPath(el, 0, siblingCache);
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
    onIgnored?: (el: Element) => void,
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

  const isNonReplacedInline = (el: Element, style: CSSStyleDeclaration): boolean =>
    readStyleProperty(style, 'display') === 'inline' && !REPLACED_TAGS.has(el.tagName.toUpperCase());

  /** `display: contents` generates no box: opacity, filter, z-index, contain, ... do nothing on it. */
  const hasNoBox = (style: CSSStyleDeclaration): boolean =>
    readStyleProperty(style, 'display') === 'contents';

  /** Containment does not apply to non-replaced inline boxes, table rows and row groups. */
  const ignoresContainment = (el: Element, style: CSSStyleDeclaration): boolean =>
    isNonReplacedInline(el, style) || TABLE_PART_DISPLAYS.has(readStyleProperty(style, 'display'));

  const hasPaintContainment = (el: Element, style: CSSStyleDeclaration): boolean =>
    (PAINT_CONTAINMENT_RE.test(readStyleProperty(style, 'contain')) ||
      CONTENT_VISIBILITY_CONTAINED.has(readStyleProperty(style, 'content-visibility'))) &&
    !hasNoBox(style) &&
    !ignoresContainment(el, style);

  /** Style of the nearest ancestor that generates a box (skips `display: contents` wrappers). */
  const getBoxParentStyle = (el: Element, ctx: ScanContext): CSSStyleDeclaration | null => {
    for (let parent = getComposedParent(el); parent; parent = getComposedParent(parent)) {
      const style = ctx.getStyle(parent);
      if (!style || !hasNoBox(style)) return style ?? null;
    }
    return null;
  };

  const isFlexOrGrid = (style: CSSStyleDeclaration | null | undefined): boolean =>
    Boolean(style) && FLEX_OR_GRID_DISPLAYS.has(readStyleProperty(style as CSSStyleDeclaration, 'display'));

  const isFlexOrGridItem = (el: Element, ctx: ScanContext): boolean =>
    isFlexOrGrid(getBoxParentStyle(el, ctx));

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

    if (hasNoBox(style)) return null;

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

    if (numericZIndex !== null && isFlexOrGrid(parentStyle)) {
      return {
        reason: `flex/grid child with z-index: ${zIndex}`,
        property: 'z-index',
        value: zIndex,
      };
    }

    const opacityRaw = readStyleProperty(style, 'opacity');
    if (opacityRaw !== '') {
      const opacity = opacityRaw.endsWith('%')
        ? Number.parseFloat(opacityRaw) / 100
        : Number.parseFloat(opacityRaw);
      if (!Number.isNaN(opacity) && opacity < 1) {
        return {
          reason: `opacity: ${opacityRaw} (< 1) creates a stacking context`,
          property: 'opacity',
          value: opacityRaw,
        };
      }
    }

    const skipTransforms = isNonReplacedInline(el, style);
    for (const rule of NON_NONE_STACKING_PROPS) {
      if (skipTransforms && TRANSFORM_PROPS.has(rule.displayProp)) continue;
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

    const skipContainment = ignoresContainment(el, style);
    const contain = readStyleProperty(style, 'contain');
    if (!skipContainment && CONTAIN_STACKING_RE.test(contain)) {
      return {
        reason: `contain: ${contain} creates a stacking context`,
        property: 'contain',
        value: contain,
      };
    }

    // Paint containment (computed `contain` stays `none`).
    const contentVisibility = readStyleProperty(style, 'content-visibility');
    if (!skipContainment && CONTENT_VISIBILITY_CONTAINED.has(contentVisibility)) {
      return {
        reason: `content-visibility: ${contentVisibility} creates a stacking context`,
        property: 'content-visibility',
        value: contentVisibility,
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

  const stackingReasonCache = new WeakMap<ScanContext, WeakMap<Element, StackingTrigger | null>>();

  /** `getStackingContextReason` for a scan: reads about 30 properties, so it runs once per element. */
  const getCachedStackingReason = (el: Element, ctx: ScanContext): StackingTrigger | null => {
    let cache = stackingReasonCache.get(ctx);
    if (!cache) {
      cache = new WeakMap();
      stackingReasonCache.set(ctx, cache);
    }
    const known = cache.get(el);
    if (known !== undefined) return known;
    const style = ctx.getStyle(el);
    const trigger = style ? getStackingContextReason(el, style, getBoxParentStyle(el, ctx)) : null;
    cache.set(el, trigger);
    return trigger;
  };

  const isExemptRootIsolation = (el: Element, trigger: StackingTrigger): boolean =>
    trigger.property === 'isolation' && matchesRootIsolationSelector(el);

  /** The property that makes an element the containing block of its `position: fixed` descendants. */
  const getFixedCaptor = (
    el: Element,
    style: CSSStyleDeclaration,
  ): { property: string; value: string; reason: string } | null => {
    if (hasNoBox(style)) return null;
    const skipTransforms = isNonReplacedInline(el, style);
    for (const rule of NON_NONE_STACKING_PROPS) {
      if (!FIXED_CAPTOR_PROPS.has(rule.displayProp)) continue;
      if (skipTransforms && TRANSFORM_PROPS.has(rule.displayProp)) continue;
      for (const prop of rule.props) {
        const value = readStyleProperty(style, prop);
        if (value && value !== 'none') {
          return { property: rule.displayProp, value, reason: rule.reason };
        }
      }
    }
    const skipContainment = ignoresContainment(el, style);
    const contain = readStyleProperty(style, 'contain');
    if (!skipContainment && CONTAIN_STACKING_RE.test(contain)) {
      return { property: 'contain', value: contain, reason: `contain: ${contain} creates a stacking context` };
    }
    const contentVisibility = readStyleProperty(style, 'content-visibility');
    if (!skipContainment && CONTENT_VISIBILITY_CONTAINED.has(contentVisibility)) {
      return {
        property: 'content-visibility',
        value: contentVisibility,
        reason: `content-visibility: ${contentVisibility} creates a stacking context`,
      };
    }
    if (!skipTransforms && readStyleProperty(style, 'transform-style') === 'preserve-3d') {
      return {
        property: 'transform-style',
        value: 'preserve-3d',
        reason: 'transform-style: preserve-3d creates a stacking context',
      };
    }
    const willChange = readStyleProperty(style, 'will-change');
    if ((skipTransforms ? WILL_CHANGE_INLINE_CAPTOR_RE : WILL_CHANGE_CAPTOR_RE).test(willChange)) {
      return {
        property: 'will-change',
        value: willChange,
        reason: `will-change: ${willChange} creates a stacking context`,
      };
    }
    return null;
  };

  /**
   * With `overflow: visible` on `<html>`, the overflow of `<body>` applies to the viewport:
   * `<body>` itself is no scroll container and does not affect `position: sticky`.
   */
  const isBodyOverflowPropagated = (ctx: ScanContext): boolean => {
    const rootStyle = ctx.getStyle(document.documentElement);
    if (!rootStyle) return false;
    const { overflowX, overflowY } = readOverflowValues(rootStyle);
    const isVisible = (value: string): boolean => value === '' || value === 'visible';
    return isVisible(overflowX) && isVisible(overflowY);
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

  const describeTrap = (selector: string, zIndex: string, trap: StackingContextInfo): string =>
    trap.numericZIndex === null
      ? `${selector} (z-index: ${zIndex}) is trapped inside ${trap.selector} because ${trap.property}: ${trap.value} establishes a new stacking context at z-index: auto.`
      : `${selector} (z-index: ${zIndex}) is scoped inside ${trap.selector} (z-index: ${trap.zIndex}) and cannot stack above siblings outside ${trap.selector}.`;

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
    let topLayerRoot: Element | null = null;
    let cursor: Element | null = getComposedParent(el);

    while (cursor && cursor !== document.documentElement) {
      const ancStyle = scanCtx.getStyle(cursor);
      if (ancStyle) {
        if (isTopLayerElement(cursor)) topLayerRoot = cursor;
        const trigger = getCachedStackingReason(cursor, scanCtx);
        if (trigger) {
          // An open dialog or popover is painted above everything outside it, so it traps nothing;
          // it only matters when its own transform/filter captures a fixed child.
          const isTrap = !topLayerRoot || (!fixedCaptor && getFixedCaptor(cursor, ancStyle) !== null);
          if (isTrap && !isExemptRootIsolation(cursor, trigger)) {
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
            if (!fixedCaptor) {
              // Looked up separately: `trigger` is only the first reason (e.g. `position: sticky`
              // on a header whose `backdrop-filter` captures the fixed child)
              const captor = getFixedCaptor(cursor, ancStyle);
              if (captor) fixedCaptor = { info: { ...info, ...captor }, element: cursor };
            }
          }
        }
      }
      if (topLayerRoot) break;
      cursor = getComposedParent(cursor);
    }

    const trappedBy = stackingChain[0] ?? null;
    const trappedByElement = chainElements[0] ?? null;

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

    const rootCause = describeTrap(elementSelector, zIndex, trappedBy);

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
      chainElements,
      topLayerRoot,
    };
  };

  const diagnoseStackingContext = (el: Element): StackingDiagnosis =>
    diagnoseStackingContextDetailed(el).diagnosis;

  const rectsOverlap = (a: DOMRect | null, b: DOMRect | null): boolean => {
    // Unknown geometry is treated as overlapping (conservative: keep the finding).
    if (!a || !b) return true;
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  };

  const getEffectiveZIndex = (
    el: Element,
    style: CSSStyleDeclaration | null,
    ctx: ScanContext,
  ): number => {
    if (!style) return 0;
    const numeric = parseNumericZIndex(readStyleProperty(style, 'z-index'));
    if (numeric === null) return 0;
    const position = readStyleProperty(style, 'position');
    if (position && position !== 'static') return numeric;
    return isFlexOrGridItem(el, ctx) ? numeric : 0;
  };

  /** An element painted on its own z-index layer inside one stacking context. */
  interface StackingParticipant {
    el: Element;
    zIndex: number;
    rect: DOMRect | null;
    /** Innermost exempt root wrapper (`#root { isolation: isolate }`) around it, if any. */
    exemptWrapper: Element | null;
  }

  const participantsCache = new WeakMap<ScanContext, WeakMap<Element, StackingParticipant[]>>();

  /**
   * Visible elements that participate directly in the stacking context of `contextEl`, in tree
   * order. Descendants of a nested stacking context are painted atomically with it and are left
   * out, so all lists of one scan together hold each element at most once (linear, cached).
   */
  const getStackingParticipants = (contextEl: Element, ctx: ScanContext): StackingParticipant[] => {
    let cache = participantsCache.get(ctx);
    if (!cache) {
      cache = new WeakMap();
      participantsCache.set(ctx, cache);
    }
    const known = cache.get(contextEl);
    if (known) return known;

    const participants: StackingParticipant[] = [];
    cache.set(contextEl, participants);
    const stack: Array<{ el: Element; exemptWrapper: Element | null }> = [];
    const pushChildren = (el: Element, exemptWrapper: Element | null): void => {
      const shadow = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
      for (const list of shadow?.children ? [el.children, shadow.children] : [el.children]) {
        for (let i = list.length - 1; i >= 0; i--) {
          const child = list[i];
          if (child) stack.push({ el: child, exemptWrapper });
        }
      }
    };

    pushChildren(contextEl, null);
    for (let item = stack.pop(); item; item = stack.pop()) {
      const { el, exemptWrapper } = item;
      if (isIgnoredElement(el)) continue;
      const style = ctx.getStyle(el);
      if (!style || readStyleProperty(style, 'display') === 'none') continue;
      // Invisible with everything in it: a closed overlay kept at `opacity: 0` covers nothing.
      if (readOpacity(style) <= 0 && !hasNoBox(style)) continue;
      const trigger = getCachedStackingReason(el, ctx);
      const position = readStyleProperty(style, 'position');
      const isPositioned = position !== '' && position !== 'static' && !hasNoBox(style);
      // Above the page with or without a trap.
      if (isPositioned && isTopLayerElement(el)) continue;
      if ((trigger || isPositioned) && isVisibleElement(el, style, ctx)) {
        participants.push({
          el,
          zIndex: getEffectiveZIndex(el, style, ctx),
          rect: ctx.getRect(el),
          exemptWrapper,
        });
      }
      if (!trigger) pushChildren(el, exemptWrapper);
      else if (isExemptRootIsolation(el, trigger)) pushChildren(el, el);
    }
    return participants;
  };

  /**
   * Looks for a visible element that participates in the same stacking context as `trapEl`
   * (the context enclosing the trap), paints ABOVE `trapEl` (higher effective z-index, or equal
   * z-index later in tree order), and overlaps `targetEl`. Such an element covers `targetEl` no
   * matter how large `targetEl`'s own z-index is, which is the user-visible symptom of a trap.
   * Only elements with a z-index below `maxZIndex` count.
   */
  const findStackingCompetitor = (
    targetEl: Element,
    trapEl: Element,
    outerEl: Element | null,
    maxZIndex: number,
    ctx: ScanContext,
  ): Element | null => {
    const searchRoot = outerEl ?? document.documentElement;
    const trapZ = getEffectiveZIndex(trapEl, ctx.getStyle(trapEl), ctx);
    const targetRect = ctx.getRect(targetEl);
    const trapAncestors = new Set<Element>();
    for (let a = getComposedParent(trapEl); a; a = getComposedParent(a)) {
      trapAncestors.add(a);
      if (a === searchRoot) break;
    }

    for (const { el, zIndex, rect, exemptWrapper } of getStackingParticipants(searchRoot, ctx)) {
      if (zIndex < trapZ || zIndex >= maxZIndex) continue;
      if (el === trapEl || !rectsOverlap(rect, targetRect) || trapAncestors.has(el)) continue;
      // Inside a root wrapper that does not contain the trap: painted with that wrapper.
      if (exemptWrapper && !trapAncestors.has(exemptWrapper)) continue;
      if (zIndex > trapZ) return el;
      const docPos =
        typeof trapEl.compareDocumentPosition === 'function' ? trapEl.compareDocumentPosition(el) : 0;
      // Bit 1 = DOCUMENT_POSITION_DISCONNECTED (e.g. across shadow trees); only trust bit 4 (FOLLOWING) when connected.
      if ((docPos & 1) === 0 && (docPos & 4) !== 0) return el;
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
    if (hasNoBox(style) || isTopLayerElement(el)) return null;

    const position = readStyleProperty(style, 'position');
    const isFixed = position === 'fixed';
    const zIndexRaw = readStyleProperty(style, 'z-index') || 'auto';
    const numericZIndex = parseNumericZIndex(zIndexRaw);
    const participatesInStacking =
      (position !== '' && position !== 'static') || isFlexOrGridItem(el, ctx);

    const meetsZThreshold =
      participatesInStacking && numericZIndex !== null && numericZIndex >= minZIndexThreshold;

    if (!isFixed && !meetsZThreshold) return null;

    const detailed = diagnoseStackingContextDetailed(el, ctx);
    const { diagnosis, trappedByElement, fixedCaptor, chainElements = [], topLayerRoot = null } = detailed;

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

      const isCaptorTrap = trapEl === fixedCaptor.element;
      const shown = isCaptorTrap ? fixedCaptor.info : trap;
      const message = isCaptorTrap
        ? `${diagnosis.elementSelector} (position: fixed, z-index: ${zIndexRaw}) is captured inside ${shown.selector} (${shown.property}: ${shown.value}), breaking viewport fixed positioning.`
        : `${diagnosis.rootCause} Also captured by ${fixedCaptor.info.selector} (${fixedCaptor.info.property}: ${fixedCaptor.info.value}).`;

      const issue: StackingIssue = {
        type: 'stacking',
        severity: 'high',
        selector: diagnosis.elementSelector,
        zIndex: numericZIndex ?? 0,
        trappedBySelector: shown.selector,
        trappedByReason: shown.reason,
        trappedByProperty: shown.property,
        trappedByValue: shown.value,
        trappedByZIndex: shown.zIndex,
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

    // Every enclosing stacking context can lose to content outside it, not only the innermost one:
    // blame the first context that does. Only then is the trap a visible bug.
    const chain = diagnosis.stackingChain;
    const isUnexpectedTrap = (info: StackingContextInfo): boolean =>
      info.numericZIndex === null || info.numericZIndex < numericZIndex;
    let trapIndex = 0;
    let competitor: Element | null = null;
    for (let i = 0; i < chain.length && !competitor; i++) {
      const info = chain[i];
      const contextEl = chainElements[i];
      if (!info || !contextEl || contextEl === topLayerRoot || !isUnexpectedTrap(info)) continue;
      competitor = findStackingCompetitor(
        el,
        contextEl,
        chainElements[i + 1] ?? topLayerRoot,
        // Outer contexts: a competitor with a higher z-index than this element would cover it
        // without any trap too (a modal above a badge), so it is no evidence of one.
        i === 0 ? Number.POSITIVE_INFINITY : numericZIndex,
        ctx,
      );
      if (competitor) trapIndex = i;
    }

    const trap = chain[trapIndex];
    const trapElement = chainElements[trapIndex] ?? null;
    if (!trap || trapElement === topLayerRoot || !isUnexpectedTrap(trap)) return null;
    const rootCause = trapIndex === 0 ? diagnosis.rootCause : describeTrap(diagnosis.elementSelector, zIndexRaw, trap);
    const suggestedFix = trapIndex === 0 ? diagnosis.suggestedFix : buildStackingFix(trap, zIndexRaw, false);
    const isLatent = competitor === null;
    const competitorSelector = competitor ? ctx.getSelector(competitor) : undefined;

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
        ? `${rootCause} (Latent: no overlapping element outside ${trap.selector} currently paints above it.)`
        : competitorSelector
          ? `${rootCause} It is painted beneath ${competitorSelector}.`
          : rootCause,
      suggestedFix,
    };
    if (includeRefs) {
      attachNonEnumerable(issue, 'elementRef', makeElementWeakRef(el));
      attachNonEnumerable(issue, 'trappedByElementRef', makeElementWeakRef(trapElement));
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
      if (ancestor === document.body && isBodyOverflowPropagated(ctx)) break;
      const ancStyle = ctx.getStyle(ancestor);
      if (ancStyle) {
        const { overflow, overflowX, overflowY } = readOverflowValues(ancStyle);

        const canScrollY =
          ancestor.clientHeight > 0 && ancestor.scrollHeight > ancestor.clientHeight + 1;
        const canScrollX =
          ancestor.clientWidth > 0 && ancestor.scrollWidth > ancestor.clientWidth + 1;

        // `overflow-x: hidden; overflow-y: auto` is a working scroll panel for `top: 0`.
        const scrollsOnStickyAxis = isHorizontalOnly
          ? canScrollX && OVERFLOW_SCROLL_VALUES.has(overflowX)
          : hasVerticalInset && canScrollY && OVERFLOW_SCROLL_VALUES.has(overflowY);
        if (scrollsOnStickyAxis) break;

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

    // 3. Axis-aware no-scroll-room check inside the containing block: the parent, or the table for
    // table cells, rows and row groups.
    let parent = getComposedParent(el);
    while (parent) {
      const display = ctx.getStyle(parent);
      if (!display || !TABLE_PART_DISPLAYS.has(readStyleProperty(display, 'display'))) break;
      parent = getComposedParent(parent);
    }
    if (parent && parent !== document.documentElement && parent !== document.body) {
      const stickyRect = ctx.getRect(el);
      const parentRect = ctx.getRect(parent);
      const parentStyle = ctx.getStyle(parent);
      // A parent that scrolls itself has its whole scrollable area as room.
      const parentOverflow = parentStyle ? readOverflowValues(parentStyle) : null;
      const scrollRoomY = OVERFLOW_SCROLL_VALUES.has(parentOverflow?.overflowY ?? '') ? parent.scrollHeight : 0;
      const scrollRoomX = OVERFLOW_SCROLL_VALUES.has(parentOverflow?.overflowX ?? '') ? parent.scrollWidth : 0;

      if (stickyRect && parentRect) {
        const hasMeasuredVert = parentRect.height > 0 || stickyRect.height > 0;
        const explicitParentHeight = parentStyle
          ? parseExplicitPx(readStyleProperty(parentStyle, 'height'))
          : null;
        const explicitStickyHeight = parseExplicitPx(readStyleProperty(style, 'height'));
        const parentHeight = hasMeasuredVert ? Math.max(parentRect.height, scrollRoomY) : (explicitParentHeight ?? 0);
        const stickyHeight = hasMeasuredVert ? stickyRect.height : (explicitStickyHeight ?? 0);
        const canCheckVert =
          hasMeasuredVert || (explicitParentHeight !== null && explicitStickyHeight !== null);
        const noVertRoom = canCheckVert && parentHeight > 0 && parentHeight <= stickyHeight + 1;

        const hasMeasuredHoriz = parentRect.width > 0 || stickyRect.width > 0;
        const explicitParentWidth = parentStyle
          ? parseExplicitPx(readStyleProperty(parentStyle, 'width'))
          : null;
        const explicitStickyWidth = parseExplicitPx(readStyleProperty(style, 'width'));
        const parentWidth = hasMeasuredHoriz ? Math.max(parentRect.width, scrollRoomX) : (explicitParentWidth ?? 0);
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

  /**
   * Whether an ancestor cuts the element off inside the viewport. An ancestor only clips boxes whose
   * containing block it is (or contains): a static `overflow: hidden` wrapper does not clip an
   * absolutely positioned child, and nothing but a captor clips a fixed one.
   */
  const isClippedByAncestor = (
    el: Element,
    position: string,
    viewportWidth: number,
    tolerance: number,
    ctx: ScanContext,
  ): boolean => {
    // Position of the box still looking for its containing block ('' = the parent is enough).
    let pending = position === 'fixed' || position === 'absolute' ? position : '';

    for (let ancestor = getComposedParent(el); ancestor; ancestor = getComposedParent(ancestor)) {
      const style = ctx.getStyle(ancestor);
      if (!style) continue;
      const { overflowX } = readOverflowValues(style);
      if (ancestor === document.documentElement) return ROOT_CLIP_VALUES.has(overflowX);

      const ancPos = readStyleProperty(style, 'position');
      if (pending) {
        const isContainingBlock =
          (pending === 'absolute' &&
            ((ancPos !== '' && ancPos !== 'static') ||
              WILL_CHANGE_POSITION_RE.test(readStyleProperty(style, 'will-change')))) ||
          getFixedCaptor(ancestor, style) !== null;
        if (isContainingBlock) pending = '';
      }
      // `overflow: hidden` on <body> applies to the viewport, however wide <body> itself is.
      if (
        pending !== 'fixed' &&
        ancestor === document.body &&
        ROOT_CLIP_VALUES.has(overflowX) &&
        isBodyOverflowPropagated(ctx)
      ) {
        return true;
      }
      if (!pending) {
        if (HORIZONTAL_CLIP_VALUES.has(overflowX) || hasPaintContainment(ancestor, style)) {
          const ancRect = ctx.getRect(ancestor);
          if (ancRect) {
            const offset = ancPos === 'fixed' ? 0 : window.scrollX || 0;
            const ancLeft = ancRect.left + offset;
            const ancRight = ancRect.right + offset;
            if (ancRight <= viewportWidth + tolerance && ancLeft >= -tolerance) return true;
          }
        }
        if (ancPos === 'absolute') pending = ancPos;
      }
    }

    return false;
  };

  /**
   * A closed drawer parked past either edge (`position: fixed; transform: translateX(100%)`) and
   * everything in it: fixed boxes never make the page scroll, so nothing is visible or broken.
   */
  const isParkedFixed = (el: Element, viewportWidth: number, ctx: ScanContext): boolean => {
    const rect = ctx.getRect(el);
    if (!rect || (rect.left < viewportWidth && rect.right > 0)) return false;
    let insideFixed = false;
    for (let node: Element | null = el; node; node = getComposedParent(node)) {
      const style = ctx.getStyle(node);
      if (!style) continue;
      // Captured: it moves with this ancestor, which may be a fixed drawer itself.
      if (insideFixed && getFixedCaptor(node, style)) insideFixed = false;
      if (readStyleProperty(style, 'position') === 'fixed') insideFixed = true;
    }
    return insideFixed;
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

    const scrollX = window.scrollX || 0;
    const position = readStyleProperty(style, 'position');
    const offset = position === 'fixed' ? 0 : scrollX;

    const docLeft = rect.left + offset;
    const docRight = rect.right + offset;

    const rightOverflow = docRight - viewportWidth;
    const leftOverflow = -docLeft;
    const exceedsRight = rightOverflow > tolerance;
    const exceedsLeft = leftOverflow > tolerance;

    if (!exceedsRight && !exceedsLeft) return null;
    // Entirely parked past the left edge (`left: -9999px` skip links / off-screen a11y text):
    // in a left-to-right document it neither shows nor makes the page scroll, so it is intentional.
    if (!exceedsRight && docRight <= 0 && readStyleProperty(style, 'direction') !== 'rtl') {
      return null;
    }
    if (isClippedByAncestor(el, position, viewportWidth, tolerance, ctx)) return null;
    if (isParkedFixed(el, viewportWidth, ctx)) return null;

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

  interface ContentOverflowCandidate {
    el: Element;
    overflowPx: number;
    direction: 'left' | 'right';
    /** Document x of the content edge that spills past the viewport (right edge for LTR, left for RTL). */
    contentEdge: number;
    docLeft: number;
    width: number;
  }

  /** An element excluded from blame (ignored subtree or invisible box) and how far right its content reaches. */
  interface ExcludedExtent {
    el: Element;
    right: number;
    hidden: boolean;
  }

  const SCROLLABLE_CONTENT_TAGS = new Set(['PRE', 'CODE', 'TABLE', 'KBD', 'SAMP']);

  /** Upper bound on `kind: 'content'` findings per scan; the rest are counted in `omittedContentOverflows`. */
  const MAX_CONTENT_OVERFLOW_ISSUES = 100;

  /** Right edge (document x) of an element's border box or of its visible-overflow content, whichever is further. */
  const measureRightExtent = (el: Element, ctx: ScanContext): number => {
    const rect = ctx.getRect(el);
    if (!rect) return 0;
    const scrollX = window.scrollX || 0;
    const style = ctx.getStyle(el);
    const fixed = style ? readStyleProperty(style, 'position') === 'fixed' : false;
    const docLeft = rect.left + (fixed ? 0 : scrollX);
    let right = docLeft + rect.width;
    const htmlEl = el as HTMLElement;
    const overflowX = style ? readOverflowValues(style).overflowX : 'visible';
    const clips = (overflowX && overflowX !== 'visible') || (style && hasPaintContainment(el, style));
    if (!clips && typeof htmlEl.scrollWidth === 'number') {
      const clientLeft = typeof htmlEl.clientLeft === 'number' ? htmlEl.clientLeft : 0;
      right = Math.max(right, docLeft + clientLeft + htmlEl.scrollWidth);
    }
    return right;
  };

  /**
   * Invisible boxes still widen their ancestors' scrollable overflow; they must never be blamed as
   * "content overflow" of an ancestor (e.g. a `visibility: hidden` submenu at `left: 100%`).
   */
  const isInvisibleBox = (el: Element, style: CSSStyleDeclaration, ctx: ScanContext): boolean => {
    if (style.display === 'none' || style.display === 'contents') return false;
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return true;
    const opacity = Number.parseFloat(readStyleProperty(style, 'opacity') || '1');
    if (Number.isFinite(opacity) && opacity <= 0) return true;
    return isVisuallyHidden(el, style, ctx);
  };

  /**
   * Records an element whose own box fits the viewport but whose `overflow-x: visible` content
   * (long unbreakable words/URLs, `<pre>` lines, fixed-width tables) spills past the viewport and
   * makes the page scroll horizontally. Resolved after the walk so only the innermost culprit is
   * reported (scrollable overflow propagates through every `visible` ancestor). Right-to-left boxes
   * spill to the left; vertical writing modes are skipped (conservative: no false positives).
   */
  const collectContentOverflowCandidate = (
    el: Element,
    style: CSSStyleDeclaration,
    viewportWidth: number,
    tolerance: number,
    ctx: ScanContext,
    candidates: ContentOverflowCandidate[],
  ): void => {
    if (viewportWidth <= 0) return;
    const { overflowX } = readOverflowValues(style);
    if ((overflowX && overflowX !== 'visible') || hasPaintContainment(el, style)) return;
    const htmlEl = el as HTMLElement;
    const scrollWidth = typeof htmlEl.scrollWidth === 'number' ? htmlEl.scrollWidth : 0;
    const clientWidth = typeof htmlEl.clientWidth === 'number' ? htmlEl.clientWidth : 0;
    if (clientWidth <= 0 || scrollWidth - clientWidth <= tolerance) return;
    const writingMode = readStyleProperty(style, 'writing-mode');
    if (writingMode && writingMode !== 'horizontal-tb') return;
    const rect = ctx.getRect(el);
    if (!rect) return;
    const position = readStyleProperty(style, 'position');
    const scrollX = window.scrollX || 0;
    const docLeft = rect.left + (position === 'fixed' ? 0 : scrollX);
    const clientLeft = typeof htmlEl.clientLeft === 'number' ? htmlEl.clientLeft : 0;
    const rtl = readStyleProperty(style, 'direction') === 'rtl';
    let direction: 'left' | 'right';
    let contentEdge: number;
    let overflowPx: number;
    if (rtl) {
      // RTL content starts at the right padding edge and spills to the left.
      contentEdge = docLeft + clientLeft + clientWidth - scrollWidth;
      overflowPx = Math.round(-contentEdge);
      direction = 'left';
    } else {
      contentEdge = docLeft + clientLeft + scrollWidth;
      overflowPx = Math.round(contentEdge - viewportWidth);
      direction = 'right';
    }
    if (overflowPx <= tolerance) return;
    if (isClippedByAncestor(el, position, viewportWidth, tolerance, ctx)) return;
    if (isParkedFixed(el, viewportWidth, ctx)) return;
    candidates.push({ el, overflowPx, direction, contentEdge, docLeft, width: rect.width });
  };

  /** Marks `el` and its composed ancestors (stopping at already-marked nodes: linear overall). */
  const markAncestors = (el: Element, marked: WeakSet<Element>, includeSelf: boolean): void => {
    let node: Element | null = includeSelf ? el : getComposedParent(el);
    while (node && !marked.has(node)) {
      marked.add(node);
      node = getComposedParent(node);
    }
  };

  /** Records, on every ancestor, the furthest right extent of excluded descendants. */
  const markExcludedExtents = (excluded: readonly ExcludedExtent[]): WeakMap<Element, number> => {
    const extents = new WeakMap<Element, number>();
    for (const entry of excluded) {
      let node: Element | null = getComposedParent(entry.el);
      while (node) {
        const prev = extents.get(node);
        if (prev !== undefined && prev >= entry.right) break;
        extents.set(node, entry.right);
        node = getComposedParent(node);
      }
    }
    return extents;
  };

  const resolveContentOverflows = (
    candidates: ContentOverflowCandidate[],
    boxElements: readonly Element[],
    excluded: readonly ExcludedExtent[],
    viewportWidth: number,
    tolerance: number,
    ctx: ScanContext,
    flaggedOverflows: WeakMap<Element, number>,
    includeRefs: boolean,
  ): { issues: OverflowIssue[]; omitted: number } => {
    const issues: OverflowIssue[] = [];
    if (candidates.length === 0) return { issues, omitted: 0 };

    // Innermost culprit only: a candidate with a candidate or an overflowing box below it is
    // explained by that descendant. Marking ancestors once keeps this O(nodes), not O(C·(C+B)).
    const hasCulpritBelow = new WeakSet<Element>();
    for (const candidate of candidates) markAncestors(candidate.el, hasCulpritBelow, false);
    for (const boxEl of boxElements) markAncestors(boxEl, hasCulpritBelow, false);
    const excludedExtents = markExcludedExtents(excluded);

    const kept: ContentOverflowCandidate[] = [];
    for (const candidate of candidates) {
      const { el } = candidate;
      if (hasCulpritBelow.has(el)) continue;
      // Ignored (`data-layout-scan-ignore` / `ignoreSelectors`) or invisible descendants that reach
      // this far explain the overflow: never blame their ancestor for them.
      if (candidate.direction === 'right') {
        const excludedRight = excludedExtents.get(el);
        if (excludedRight !== undefined && excludedRight >= candidate.contentEdge - tolerance) continue;
      }
      let anc: Element | null = getComposedParent(el);
      let explainedByAncestor = false;
      while (anc && anc !== document.documentElement && anc !== document.body) {
        const ancOverflow = flaggedOverflows.get(anc);
        if (ancOverflow !== undefined && candidate.overflowPx <= ancOverflow + tolerance) {
          explainedByAncestor = true;
          break;
        }
        anc = getComposedParent(anc);
      }
      if (explainedByAncestor) continue;
      kept.push(candidate);
    }

    kept.sort((a, b) => b.overflowPx - a.overflowPx);
    const omitted = Math.max(0, kept.length - MAX_CONTENT_OVERFLOW_ISSUES);
    for (const candidate of kept.slice(0, MAX_CONTENT_OVERFLOW_ISSUES)) {
      const { el } = candidate;
      flaggedOverflows.set(el, candidate.overflowPx);
      const selector = ctx.getSelector(el);
      const reactSource = ctx.getReact(el);
      const scrollableTag = SCROLLABLE_CONTENT_TAGS.has(el.tagName.toUpperCase());
      const right = candidate.direction === 'right';
      const issue: OverflowIssue = {
        type: 'overflow',
        kind: 'content',
        selector,
        overflowPx: candidate.overflowPx,
        direction: candidate.direction,
        rect: right
          ? {
              left: Math.round(candidate.docLeft),
              right: Math.round(candidate.contentEdge),
              width: Math.round(candidate.width),
            }
          : {
              left: Math.round(candidate.contentEdge),
              right: Math.round(candidate.docLeft + candidate.width),
              width: Math.round(candidate.width),
            },
        viewportWidth,
        ...(reactSource ? { reactSource } : {}),
        message: right
          ? `${selector} fits the ${viewportWidth}px viewport, but its content (long unbreakable text, a code line, or fixed-width content) overflows it by +${candidate.overflowPx}px and makes the page scroll horizontally.`
          : `${selector} fits the ${viewportWidth}px viewport, but its right-to-left content (long unbreakable text, a code line, or fixed-width content) spills past the left edge by +${candidate.overflowPx}px.`,
        suggestedFix: scrollableTag
          ? `Let ${selector} scroll on its own (overflow-x: auto; max-width: 100%) instead of widening the page.`
          : `Allow wrapping inside ${selector} (overflow-wrap: anywhere; or word-break: break-word for long URLs/words), or constrain the fixed-width child (max-width: 100%).`,
      };
      if (includeRefs) {
        attachNonEnumerable(issue, 'elementRef', makeElementWeakRef(el));
      }
      issues.push(issue);
    }
    return { issues, omitted };
  };

  /**
   * Last-resort signal: the document scrolls horizontally but no element was isolated (culprit
   * deeper than `maxDepth`, inside a closed shadow root, or a pseudo-element). Skipped when an
   * ignored subtree (`data-layout-scan-ignore` / `ignoreSelectors`) is itself past the edge.
   */
  const inspectDocumentOverflow = (
    viewportWidth: number,
    tolerance: number,
    ctx: ScanContext,
    excluded: readonly ExcludedExtent[] = [],
  ): OverflowIssue | null => {
    const root = document.documentElement;
    if (!root || viewportWidth <= 0) return null;
    const scrollWidth = typeof root.scrollWidth === 'number' ? root.scrollWidth : 0;
    const overflowPx = Math.round(scrollWidth - viewportWidth);
    if (overflowPx <= tolerance) return null;
    const rootStyle = ctx.getStyle(root);
    if (rootStyle && ROOT_CLIP_VALUES.has(readOverflowValues(rootStyle).overflowX)) return null;
    const bodyStyle = document.body ? ctx.getStyle(document.body) : null;
    if (bodyStyle && ROOT_CLIP_VALUES.has(readOverflowValues(bodyStyle).overflowX)) return null;
    const ignoredSelector = activeIgnoreSelector
      ? `[data-layout-scan-ignore], ${activeIgnoreSelector}`
      : '[data-layout-scan-ignore]';
    try {
      const ignored = document.querySelectorAll(ignoredSelector);
      for (let i = 0; i < ignored.length; i++) {
        const node = ignored[i];
        const r = node ? ctx.getRect(node) : null;
        if (r && r.right > viewportWidth + tolerance) return null;
      }
    } catch {
      // ignore selector errors (validated earlier)
    }
    let widestHidden: ExcludedExtent | null = null;
    for (const entry of excluded) {
      if (entry.right <= viewportWidth + tolerance) continue;
      if (!entry.hidden) return null; // an ignored subtree widens the page: intentional
      if (!widestHidden || entry.right > widestHidden.right) widestHidden = entry;
    }
    if (widestHidden) {
      const selector = ctx.getSelector(widestHidden.el);
      const reactSource = ctx.getReact(widestHidden.el);
      const rect = ctx.getRect(widestHidden.el);
      return {
        type: 'overflow',
        kind: 'document',
        selector,
        overflowPx,
        direction: 'right',
        rect: {
          left: Math.round(rect ? rect.left : 0),
          right: Math.round(widestHidden.right),
          width: Math.round(rect ? rect.width : 0),
        },
        viewportWidth,
        ...(reactSource ? { reactSource } : {}),
        message: `The page scrolls horizontally (document is ${scrollWidth}px wide in a ${viewportWidth}px viewport) because the invisible element ${selector} (visibility: hidden, opacity: 0 or clipped) still extends to ${Math.round(widestHidden.right)}px.`,
        suggestedFix: `Remove ${selector} from layout while hidden (display: none), or keep it inside the viewport (e.g. open submenus to the left near the edge), or clip it with overflow-x: clip on its positioned ancestor.`,
      };
    }
    return {
      type: 'overflow',
      kind: 'document',
      selector: 'html',
      overflowPx,
      direction: 'right',
      rect: { left: 0, right: scrollWidth, width: scrollWidth },
      viewportWidth,
      message: `The page scrolls horizontally (document is ${scrollWidth}px wide in a ${viewportWidth}px viewport), but no single overflowing element was isolated (it may be deeper than maxDepth, in a closed shadow root, or a ::before/::after box).`,
      suggestedFix:
        'Find the widest element in DevTools (e.g. temporarily add `* { outline: 1px solid red }`) and constrain it (max-width: 100%, min-width: 0, overflow-wrap: anywhere); do not hide the overflow on html/body.',
    };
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
      if (
        !Number.isFinite(entry.value) ||
        entry.value <= 0 ||
        !Number.isFinite(entry.startTime)
      ) {
        continue;
      }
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

  // --- Touch target size detector (WCAG 2.2 SC 2.5.8) ---

  const resolveMinTouchTargetPx = (
    viewportWidth: number,
    explicit?: number,
  ): number => {
    if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
      return explicit;
    }
    return viewportWidth > MOBILE_TABLET_MAX_WIDTH
      ? WCAG_AA_TOUCH_TARGET_PX
      : DEFAULT_MOBILE_TOUCH_TARGET_PX;
  };

  // `:disabled` also covers controls inside `<fieldset disabled>`.
  const DISABLED_CONTROL_SELECTOR =
    'button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled="true"]';

  const isDisabledControl = (el: Element): boolean => el.matches(DISABLED_CONTROL_SELECTOR);

  const isAriaHidden = (el: Element): boolean => {
    let node: Element | null = el;
    let hops = 0;
    while (node && hops < 32) {
      if (node.getAttribute('aria-hidden') === 'true') return true;
      node = getComposedParent(node);
      hops++;
    }
    return false;
  };

  const isInteractiveCandidate = (el: Element): boolean => {
    if (typeof el.matches !== 'function') return false;
    if (isDisabledControl(el) || isAriaHidden(el)) return false;
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' && (el.getAttribute('type') ?? '').toLowerCase() === 'hidden') {
      return false;
    }
    try {
      return el.matches(INTERACTIVE_SELECTOR);
    } catch {
      return false;
    }
  };

  const areNestedElements = (a: Element, b: Element): boolean => {
    if (a === b) return true;
    let cursor: Element | null = getComposedParent(a);
    let hops = 0;
    while (cursor && hops < 64) {
      if (cursor === b) return true;
      cursor = getComposedParent(cursor);
      hops++;
    }
    cursor = getComposedParent(b);
    hops = 0;
    while (cursor && hops < 64) {
      if (cursor === a) return true;
      cursor = getComposedParent(cursor);
      hops++;
    }
    return false;
  };

  const round1 = (value: number): number => Math.round(value * 10) / 10;

  interface InteractiveCandidate {
    el: Element;
    rect: DOMRect;
    /**
     * `true` for targets exempt from WCAG 2.5.8 sizing (inline links inside a sentence). They
     * still count as neighbors for other targets' spacing checks but are never reported.
     */
    exempt?: boolean;
  }

  const ZERO_CLIP_RE =
    /^rect\(\s*0(?:px)?(?:[\s,]+0(?:px)?){3}\s*\)$/i;
  const HIDDEN_CLIP_PATH_RE = /^inset\(\s*(?:50|100)%\s*\)$/i;

  /**
   * Returns `true` for the "visually hidden" / screen-reader-only pattern (`.sr-only`,
   * `.visually-hidden`, unfocused skip links): a `<= 1x1px` box, a zero `clip: rect(0 0 0 0)`
   * on an absolutely positioned element, or `clip-path: inset(50%)`. Such elements are not
   * visible targets or visible text, so touch-target and contrast checks skip them.
   */
  const isVisuallyHidden = (
    el: Element,
    style: CSSStyleDeclaration,
    ctx: ScanContext,
  ): boolean => {
    const rect = ctx.getRect(el);
    if (rect && rect.width <= 1 && rect.height <= 1) return true;
    const position = readStyleProperty(style, 'position');
    const clip = readStyleProperty(style, 'clip');
    if ((position === 'absolute' || position === 'fixed') && clip && ZERO_CLIP_RE.test(clip)) {
      return true;
    }
    const clipPath = readStyleProperty(style, 'clip-path');
    return Boolean(clipPath && HIDDEN_CLIP_PATH_RE.test(clipPath));
  };

  const hasNonWhitespaceTextSibling = (el: Element): boolean => {
    const parent = el.parentNode;
    if (!parent) return false;
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      if (node !== el && node.nodeType === 3 && node.textContent?.trim()) {
        return true;
      }
    }
    return false;
  };

  /**
   * WCAG 2.5.8 "Inline" exception: a link rendered inline inside a sentence/paragraph whose size
   * is constrained by the surrounding line-height. Detected as an inline-level `<a>` / `role=link`
   * with non-whitespace text next to it (walking up through at most 3 inline wrappers such as
   * `<strong>` / `<em>`).
   */
  const isInlineTextLink = (el: Element, style: CSSStyleDeclaration, ctx: ScanContext): boolean => {
    const tag = el.tagName.toUpperCase();
    if (tag !== 'A' && el.getAttribute('role') !== 'link') return false;
    const display = readStyleProperty(style, 'display');
    // jsdom (tests) reports '' for anchors; real browsers always resolve `inline`.
    if (display !== 'inline' && display !== '') return false;
    let node: Element | null = el;
    for (let hops = 0; node && hops < 4; hops++) {
      if (hasNonWhitespaceTextSibling(node)) return true;
      const parent: Element | null = node.parentElement;
      if (!parent) return false;
      const parentStyle = ctx.getStyle(parent);
      const parentDisplay = parentStyle ? readStyleProperty(parentStyle, 'display') : '';
      if (parentDisplay !== 'inline' && parentDisplay !== '') {
        return false;
      }
      node = parent;
    }
    return false;
  };

  /**
   * Clickable area of a target where it is larger than its own box: an inline link around an image
   * (the box of the `<a>` is only one line high), or an input inside its `<label>`.
   */
  const getHitRect = (
    el: Element,
    rect: DOMRect,
    style: CSSStyleDeclaration,
    ctx: ScanContext,
  ): DOMRect => {
    const parts: Element[] = [];
    const addClickableChildren = (parent: Element): void => {
      for (const child of Array.from(parent.children)) {
        const childStyle = ctx.getStyle(child);
        if (!childStyle || !isVisibleElement(child, childStyle, ctx)) continue;
        if (readStyleProperty(childStyle, 'pointer-events') === 'none') continue;
        parts.push(child);
        if (hasNoBox(childStyle) || isNonReplacedInline(child, childStyle)) addClickableChildren(child);
      }
    };
    if (readStyleProperty(style, 'display') === 'inline') addClickableChildren(el);
    if (el.tagName.toUpperCase() === 'INPUT') {
      // A click on a label only reaches its one labeled control.
      const label = el.closest('label');
      if (label?.control === el) parts.push(label);
    }
    let { left, top, right, bottom } = rect;
    for (const part of parts) {
      const box = ctx.getRect(part);
      if (!box || box.width <= 0 || box.height <= 0) continue;
      left = Math.min(left, box.left);
      top = Math.min(top, box.top);
      right = Math.max(right, box.right);
      bottom = Math.max(bottom, box.bottom);
    }
    if (left === rect.left && top === rect.top && right === rect.right && bottom === rect.bottom) {
      return rect;
    }
    const merged = { x: left, y: top, left, top, right, bottom, width: right - left, height: bottom - top };
    return { ...merged, toJSON: () => merged };
  };

  /** Collects a touch-target candidate (skipping visually hidden ones, flagging inline links as exempt). */
  const collectTouchCandidate = (
    el: Element,
    style: CSSStyleDeclaration,
    ctx: ScanContext,
    candidates: InteractiveCandidate[],
  ): void => {
    if (!isInteractiveCandidate(el)) return;
    const ownRect = ctx.getRect(el);
    if (!ownRect || ownRect.width <= 0 || ownRect.height <= 0) return;
    if (isVisuallyHidden(el, style, ctx)) return;
    const rect = getHitRect(el, ownRect, style, ctx);
    candidates.push(
      isInlineTextLink(el, style, ctx) ? { el, rect, exempt: true } : { el, rect },
    );
  };

  /** Distance from point (px, py) to the nearest point of `rect` (0 when inside). */
  const pointToRectDistance = (px: number, py: number, rect: DOMRect): number => {
    const dx = Math.max(rect.left - px, 0, px - rect.right);
    const dy = Math.max(rect.top - py, 0, py - rect.bottom);
    return Math.hypot(dx, dy);
  };

  const buildTouchTargetIssues = (
    candidates: InteractiveCandidate[],
    minRequired: number,
    ctx: ScanContext,
    includeRefs: boolean,
  ): TouchTargetIssue[] => {
    const issues: TouchTargetIssue[] = [];
    const checkCrowding = candidates.length <= MAX_CROWDING_INTERACTIVE_COUNT;
    const radius = WCAG_AA_TOUCH_TARGET_PX / 2;
    const isUndersized = (r: DOMRect): boolean =>
      r.width < WCAG_AA_TOUCH_TARGET_PX || r.height < WCAG_AA_TOUCH_TARGET_PX;

    for (let i = 0; i < candidates.length; i++) {
      const item = candidates[i];
      if (!item || item.exempt) continue;
      const { el, rect } = item;
      const width = rect.width;
      const height = rect.height;
      if (width <= 0 || height <= 0) continue;
      if (width >= minRequired && height >= minRequired) continue;

      const isUndersizedTarget = isUndersized(rect);
      const roundedW = round1(width);
      const roundedH = round1(height);

      let nearestNeighborSelector: string | undefined;
      let nearestNeighborGapPx: number | undefined;
      let crowded = false;

      if (isUndersizedTarget && checkCrowding) {
        // WCAG 2.2 SC 2.5.8 spacing exception: a 24px-diameter circle centred on this target's
        // bounding box must not intersect another target, nor the 24px circle of another
        // undersized target.
        const cx = rect.left + width / 2;
        const cy = rect.top + height / 2;
        let minGap = Infinity;
        let nearestEl: Element | null = null;
        for (let j = 0; j < candidates.length; j++) {
          if (i === j) continue;
          const other = candidates[j];
          if (!other) continue;
          const b = other.rect;
          let violates = pointToRectDistance(cx, cy, b) < radius;
          if (!violates && isUndersized(b)) {
            const ox = b.left + b.width / 2;
            const oy = b.top + b.height / 2;
            violates = Math.hypot(cx - ox, cy - oy) < WCAG_AA_TOUCH_TARGET_PX;
          }
          if (!violates) continue;
          if (areNestedElements(el, other.el)) continue;
          const dx = Math.max(0, Math.max(rect.left - b.right, b.left - rect.right));
          const dy = Math.max(0, Math.max(rect.top - b.bottom, b.top - rect.bottom));
          const gap = Math.hypot(dx, dy);
          if (gap < minGap) {
            minGap = gap;
            nearestEl = other.el;
          }
        }
        if (nearestEl) {
          crowded = true;
          nearestNeighborSelector = ctx.getSelector(nearestEl);
          nearestNeighborGapPx = Math.round(minGap);
        }
      }

      // Undersized (< 24px) targets fail WCAG 2.2 AA only when the spacing exception also fails
      // (or cannot be verified because the page has too many interactive elements).
      const passesSpacingException = isUndersizedTarget && checkCrowding && !crowded;
      const isAaError = isUndersizedTarget && !passesSpacingException;
      const severity: TouchTargetIssue['severity'] = isAaError ? 'error' : 'warning';

      const selector = ctx.getSelector(el);
      const reactSource = ctx.getReact(el);
      const crowdingNote = crowded
        ? ` and is crowded near ${nearestNeighborSelector} (${nearestNeighborGapPx}px gap; 24px spacing circles intersect)`
        : '';
      const aaNote = isAaError
        ? ', fails WCAG 2.2 AA 24px minimum'
        : passesSpacingException
          ? ', passes WCAG 2.2 AA only via the 24px spacing exception'
          : '';
      const message = `${selector} is ${roundedW}x${roundedH}px (below ${minRequired}x${minRequired}px${aaNote})${crowdingNote}.`;
      const suggestedFix = crowded
        ? `Increase ${selector} hit area to at least ${minRequired}x${minRequired}px (min-width/min-height or padding) and add spacing from ${nearestNeighborSelector} (currently ${nearestNeighborGapPx}px gap).`
        : `Increase ${selector} hit area to at least ${minRequired}x${minRequired}px (e.g. min-width: ${minRequired}px; min-height: ${minRequired}px; or padding).`;

      const issue: TouchTargetIssue = {
        type: 'touch-target',
        selector,
        width: roundedW,
        height: roundedH,
        minRequired,
        severity,
        ...(crowded
          ? {
              crowded: true,
              nearestNeighborSelector,
              nearestNeighborGapPx,
            }
          : {}),
        ...(passesSpacingException ? { spacingException: true } : {}),
        ...(reactSource ? { reactSource } : {}),
        message,
        suggestedFix,
      };
      if (includeRefs) {
        attachNonEnumerable(issue, 'elementRef', makeElementWeakRef(el));
      }
      issues.push(issue);
    }

    return issues;
  };

  // --- WCAG 2.1/2.2 color contrast detector (SC 1.4.3) ---

  interface RgbaColor {
    r: number;
    g: number;
    b: number;
    a: number;
  }

  const clamp255 = (n: number): number => Math.max(0, Math.min(255, n));
  const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

  const parseAlphaToken = (raw: string): number | null => {
    const token = raw.trim().toLowerCase();
    if (!token) return null;
    if (token === 'none') return 0;
    if (token.endsWith('%')) {
      const pct = Number.parseFloat(token.slice(0, -1));
      return Number.isFinite(pct) ? clamp01(pct / 100) : null;
    }
    const num = Number.parseFloat(token);
    return Number.isFinite(num) ? clamp01(num) : null;
  };

  const parseRgbChannel = (raw: string): number | null => {
    const token = raw.trim().toLowerCase();
    if (!token) return null;
    if (token === 'none') return 0;
    if (token.endsWith('%')) {
      const pct = Number.parseFloat(token.slice(0, -1));
      return Number.isFinite(pct) ? clamp255((pct / 100) * 255) : null;
    }
    const num = Number.parseFloat(token);
    return Number.isFinite(num) ? clamp255(num) : null;
  };

  const parseHexColor = (hex: string): RgbaColor | null => {
    const h = hex.toLowerCase();
    if (h.length === 3 || h.length === 4) {
      const r = Number.parseInt(h[0]! + h[0]!, 16);
      const g = Number.parseInt(h[1]! + h[1]!, 16);
      const b = Number.parseInt(h[2]! + h[2]!, 16);
      const a = h.length === 4 ? Number.parseInt(h[3]! + h[3]!, 16) / 255 : 1;
      if ([r, g, b, a].some((v) => Number.isNaN(v))) return null;
      return { r, g, b, a };
    }
    if (h.length === 6 || h.length === 8) {
      const r = Number.parseInt(h.slice(0, 2), 16);
      const g = Number.parseInt(h.slice(2, 4), 16);
      const b = Number.parseInt(h.slice(4, 6), 16);
      const a = h.length === 8 ? Number.parseInt(h.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].some((v) => Number.isNaN(v))) return null;
      return { r, g, b, a };
    }
    return null;
  };

  const toSrgbChannel = (linear: number): number => {
    const abs = Math.abs(linear);
    const encoded = abs <= 0.0031308 ? abs * 12.92 : 1.055 * abs ** (1 / 2.4) - 0.055;
    return clamp255(Math.sign(linear) * encoded * 255);
  };

  const fromSrgbUnit = (unit: number): number => {
    const abs = Math.abs(unit);
    const linear = abs <= 0.04045 ? abs / 12.92 : ((abs + 0.055) / 1.055) ** 2.4;
    return Math.sign(unit) * linear;
  };

  /**
   * Color functions that browsers keep in computed styles: `oklch()`, `oklab()`, `lch()`, `lab()`
   * and `color(srgb | srgb-linear | display-p3 ...)` (`color-mix()` computes to one of these).
   * Out-of-gamut colors are clipped to sRGB. Other color spaces return `null` (unknown).
   */
  const parseWideColor = (value: string): RgbaColor | null => {
    const match = /^(oklch|oklab|lch|lab|color)\(([^()]*)\)$/.exec(value);
    if (!match) return null;
    const fn = match[1] as string;
    const [channelPart = '', alphaPart] = (match[2] as string).split('/');
    const tokens = channelPart.trim().split(/\s+/);
    const space = fn === 'color' ? tokens.shift() : fn;
    if (tokens.length !== 3) return null;
    const a = alphaPart === undefined ? 1 : parseAlphaToken(alphaPart);
    if (a === null) return null;

    /** `percentBase` is the value of `100%`. */
    const num = (index: number, percentBase: number): number => {
      const token = tokens[index] as string;
      if (token === 'none') return 0;
      const parsed = Number.parseFloat(token);
      return token.endsWith('%') ? (parsed / 100) * percentBase : parsed;
    };
    const build = (r: number, g: number, b: number): RgbaColor | null =>
      [r, g, b].every(Number.isFinite)
        ? { r: toSrgbChannel(r), g: toSrgbChannel(g), b: toSrgbChannel(b), a }
        : null;

    if (fn === 'color') {
      const [r, g, b] = [num(0, 1), num(1, 1), num(2, 1)];
      if (space === 'srgb-linear') return build(r, g, b);
      const [lr, lg, lb] = [fromSrgbUnit(r), fromSrgbUnit(g), fromSrgbUnit(b)];
      if (space === 'srgb') return build(lr, lg, lb);
      if (space !== 'display-p3') return null;
      return build(
        1.2249401763 * lr - 0.2249401763 * lg,
        -0.0420569547 * lr + 1.0420569547 * lg,
        -0.0196375546 * lr - 0.0786360456 * lg + 1.0982736001 * lb,
      );
    }

    const isOk = fn.startsWith('ok');
    const lightness = num(0, isOk ? 1 : 100);
    let labA: number;
    let labB: number;
    if (fn.endsWith('lch')) {
      const chroma = num(1, isOk ? 0.4 : 150);
      const hue = (num(2, 360) * Math.PI) / 180;
      labA = chroma * Math.cos(hue);
      labB = chroma * Math.sin(hue);
    } else {
      labA = num(1, isOk ? 0.4 : 125);
      labB = num(2, isOk ? 0.4 : 125);
    }

    if (isOk) {
      const l = (lightness + 0.3963377774 * labA + 0.2158037573 * labB) ** 3;
      const m = (lightness - 0.1055613458 * labA - 0.0638541728 * labB) ** 3;
      const s = (lightness - 0.0894841775 * labA - 1.291485548 * labB) ** 3;
      return build(
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
      );
    }

    // CIE Lab (D50) -> XYZ D50 -> linear sRGB
    const fy = (lightness + 16) / 116;
    const fInverse = (t: number): number => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
    const x = 0.9642956764 * fInverse(fy + labA / 500);
    const y = fInverse(fy);
    const z = 0.8251046025 * fInverse(fy - labB / 200);
    return build(
      3.1341359570 * x - 1.6173863322 * y - 0.4906619460 * z,
      -0.9787955029 * x + 1.9162545673 * y + 0.0334427312 * z,
      0.0719553799 * x - 0.2289768264 * y + 1.4053860583 * z,
    );
  };

  const parseCssColor = (raw: string | null | undefined): RgbaColor | null => {
    if (!raw) return null;
    const value = raw.trim().toLowerCase();
    if (!value) return null;
    if (value === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    if (value.startsWith('#')) return parseHexColor(value.slice(1));

    const namedHex = NAMED_COLORS[value];
    if (namedHex) return parseHexColor(namedHex);

    if ((value.startsWith('rgb(') || value.startsWith('rgba(')) && value.endsWith(')')) {
      const innerStart = value.indexOf('(') + 1;
      const inner = value.slice(innerStart, -1).trim();
      if (!inner) return null;

      let rgbPart = inner;
      let alphaPart: string | undefined;

      const slashIdx = inner.indexOf('/');
      if (slashIdx !== -1) {
        rgbPart = inner.slice(0, slashIdx).trim();
        alphaPart = inner.slice(slashIdx + 1).trim();
      }

      const tokens = rgbPart.includes(',')
        ? rgbPart.split(',').map((t) => t.trim()).filter(Boolean)
        : rgbPart.split(/\s+/).filter(Boolean);

      if (tokens.length < 3 || tokens.length > 4) return null;
      if (tokens.length === 4 && alphaPart !== undefined) return null;
      if (tokens.length === 4) alphaPart = tokens[3];

      const r = parseRgbChannel(tokens[0]!);
      const g = parseRgbChannel(tokens[1]!);
      const b = parseRgbChannel(tokens[2]!);
      const a = alphaPart !== undefined ? parseAlphaToken(alphaPart) : 1;
      if (r === null || g === null || b === null || a === null) return null;
      return { r, g, b, a };
    }

    return parseWideColor(value);
  };

  const compositeOver = (fg: RgbaColor, bg: RgbaColor): RgbaColor => {
    const outA = fg.a + bg.a * (1 - fg.a);
    if (outA <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
      r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / outA,
      g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / outA,
      b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / outA,
      a: outA,
    };
  };

  const toHexByte = (n: number): string =>
    Math.round(clamp255(n)).toString(16).padStart(2, '0');

  const rgbToHex = (c: { r: number; g: number; b: number }): string =>
    `#${toHexByte(c.r)}${toHexByte(c.g)}${toHexByte(c.b)}`;

  const toLinearChannel = (channel: number): number => {
    const s = clamp255(channel) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };

  const relativeLuminance = (c: { r: number; g: number; b: number }): number =>
    0.2126 * toLinearChannel(c.r) +
    0.7152 * toLinearChannel(c.g) +
    0.0722 * toLinearChannel(c.b);

  const contrastRatio = (
    c1: { r: number; g: number; b: number },
    c2: { r: number; g: number; b: number },
  ): number => {
    const l1 = relativeLuminance(c1);
    const l2 = relativeLuminance(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  const mixRgb = (
    from: { r: number; g: number; b: number },
    to: { r: number; g: number; b: number },
    t: number,
  ): { r: number; g: number; b: number } => ({
    r: Math.round(from.r + (to.r - from.r) * t),
    g: Math.round(from.g + (to.g - from.g) * t),
    b: Math.round(from.b + (to.b - from.b) * t),
  });

  /** Contrast that a candidate `color` value reaches once rendered (after opacity and layers). */
  type ContrastOf = (candidate: { r: number; g: number; b: number }) => number;

  const searchCompliantMix = (
    fg: { r: number; g: number; b: number },
    target: { r: number; g: number; b: number },
    contrastOf: ContrastOf,
    requiredRatio: number,
  ): { t: number; hex: string } | null => {
    if (contrastOf(target) < requiredRatio) return null;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      const mixed = mixRgb(fg, target, mid);
      if (contrastOf(mixed) >= requiredRatio) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    let candidate = mixRgb(fg, target, hi);
    // Guarantee quantized integer RGB satisfies requiredRatio even across rounding boundaries.
    if (contrastOf(candidate) < requiredRatio) {
      candidate = target;
    }
    return { t: hi, hex: rgbToHex(candidate) };
  };

  /** Closest compliant color, or the better of black/white with `reachable: false` if none exists. */
  const suggestCompliantColor = (
    fg: { r: number; g: number; b: number },
    bg: { r: number; g: number; b: number },
    contrastOf: ContrastOf,
    requiredRatio: number,
  ): { hex: string; reachable: boolean } => {
    const black = { r: 0, g: 0, b: 0 };
    const white = { r: 255, g: 255, b: 255 };
    const dark = searchCompliantMix(fg, black, contrastOf, requiredRatio);
    const light = searchCompliantMix(fg, white, contrastOf, requiredRatio);
    if (dark && light) {
      const preferDark =
        Math.abs(dark.t - light.t) < 0.001 ? relativeLuminance(bg) > 0.5 : dark.t <= light.t;
      return { hex: preferDark ? dark.hex : light.hex, reachable: true };
    }
    const only = dark ?? light;
    if (only) return { hex: only.hex, reachable: true };
    return { hex: contrastOf(black) >= contrastOf(white) ? '#000000' : '#ffffff', reachable: false };
  };

  const parseFontSizePx = (raw: string): number => {
    if (!raw) return 16;
    const value = raw.trim().toLowerCase();
    const num = Number.parseFloat(value);
    if (!Number.isFinite(num) || num <= 0) return 16;
    if (value.endsWith('pt')) return num * (96 / 72);
    return num;
  };

  const isBoldFontWeight = (raw: string): boolean => {
    const value = raw.trim().toLowerCase();
    if (value === 'bold' || value === 'bolder') return true;
    const num = Number.parseInt(value, 10);
    return Number.isFinite(num) && num >= 700;
  };

  const getDirectTextSample = (el: Element): string | null => {
    let text = '';
    for (let node = el.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 3 && node.textContent) {
        const trimmed = node.textContent.trim();
        if (trimmed) {
          text = text ? `${text} ${trimmed}` : trimmed;
          if (text.length >= 60) break;
        }
      }
    }
    if (!text) return null;
    return text.length > 60 ? `${text.slice(0, 57)}...` : text;
  };

  const readOpacity = (style: CSSStyleDeclaration): number => {
    const raw = readStyleProperty(style, 'opacity');
    if (!raw) return 1;
    const parsed = raw.endsWith('%') ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw);
    return Number.isFinite(parsed) ? clamp01(parsed) : 1;
  };

  const WHITE_CANVAS: RgbaColor = { r: 255, g: 255, b: 255, a: 1 };
  /** Chromium's dark-scheme `Canvas` color, used if the system color cannot be resolved. */
  const DARK_CANVAS: RgbaColor = { r: 18, g: 18, b: 18, a: 1 };
  const canvasColorCache = new WeakMap<ScanContext, RgbaColor>();

  const prefersDarkScheme = (): boolean => {
    try {
      return typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches === true;
    } catch {
      return false;
    }
  };

  /**
   * Resolves the page canvas color behind elements without any opaque background. Light pages
   * use white; pages that opt into a dark color scheme (`color-scheme` on `:root` or
   * `<meta name="color-scheme">`) get the browser's dark `Canvas` color, so default dark-mode
   * text is not reported as "white on white". Cached per scan.
   */
  const resolveCanvasColor = (ctx: ScanContext): RgbaColor => {
    const cached = canvasColorCache.get(ctx);
    if (cached) return cached;
    let result = WHITE_CANVAS;
    try {
      const root = document.documentElement;
      const rootStyle = root ? ctx.getStyle(root) : null;
      const cssScheme = rootStyle ? readStyleProperty(rootStyle, 'color-scheme') : '';
      const meta = document.querySelector('meta[name="color-scheme" i]');
      const metaScheme = meta?.getAttribute('content') ?? '';
      const scheme = cssScheme && cssScheme !== 'normal' ? cssScheme : metaScheme;
      const tokens = scheme.toLowerCase().split(/\s+/).filter(Boolean);
      const hasDark = tokens.includes('dark');
      const hasLight = tokens.includes('light');
      const usesDark = hasDark && (!hasLight || prefersDarkScheme());
      if (usesDark && root) {
        result = DARK_CANVAS;
        // Read the exact system color through a temporary, ignored, invisible probe element.
        const probe = document.createElement('div');
        probe.setAttribute('data-layout-scan-ignore', 'true');
        probe.setAttribute('aria-hidden', 'true');
        probe.style.cssText =
          'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;background-color:Canvas';
        try {
          root.appendChild(probe);
          const resolved = parseCssColor(getComputedStyle(probe).backgroundColor);
          if (resolved && resolved.a >= 1) result = resolved;
        } finally {
          probe.remove();
        }
      }
    } catch {
      result = WHITE_CANVAS;
    }
    canvasColorCache.set(ctx, result);
    return result;
  };

  /** Without a background on `<html>`, the background of `<body>` is painted on the page canvas. */
  const isBodyBackgroundPropagated = (ctx: ScanContext): boolean => {
    const rootStyle = ctx.getStyle(document.documentElement);
    if (!rootStyle) return false;
    const image = readStyleProperty(rootStyle, 'background-image');
    const color = parseCssColor(readStyleProperty(rootStyle, 'background-color') || 'transparent');
    return (!image || image === 'none') && color?.a === 0;
  };

  const inspectContrastForElement = (
    el: Element,
    style: CSSStyleDeclaration,
    ctx: ScanContext,
    includeRefs: boolean,
  ): ContrastIssue | null => {
    if (el.namespaceURI === 'http://www.w3.org/2000/svg') return null;
    if (SKIP_CONTRAST_TAGS.has(el.tagName.toUpperCase())) return null;
    // WCAG 1.4.3 exempts inactive controls, including the text elements inside them.
    if (el.closest(DISABLED_CONTROL_SELECTOR) || isAriaHidden(el)) return null;

    const textSample = getDirectTextSample(el);
    if (!textSample) return null;

    const rect = ctx.getRect(el);
    if (!rect || (rect.width <= 0 && rect.height <= 0)) return null;
    if (isVisuallyHidden(el, style, ctx)) return null;

    const fgRaw = parseCssColor(readStyleProperty(style, 'color'));
    // Fully transparent glyphs (`color: transparent`, e.g. image-replacement or text revealed via
    // `background-clip: text` on an ancestor) have no measurable contrast; skip instead of
    // reporting a bogus 1:1 ratio.
    if (!fgRaw || fgRaw.a <= 0) return null;

    // Background color and opacity of the element and every ancestor. `opacity` fades a whole
    // group (text and backgrounds inside it together), so both are applied level by level.
    const TRANSPARENT: RgbaColor = { r: 0, g: 0, b: 0, a: 0 };
    const levels: Array<{ color: RgbaColor; opacity: number }> = [];
    let effectiveOpacity = 1;
    let backdropAlpha = 0;
    let inTopLayer = false;
    let canvasBackground: RgbaColor | null = null;
    for (let cursor: Element | null = el; cursor; cursor = getComposedParent(cursor)) {
      const ancStyle = ctx.getStyle(cursor);
      if (!ancStyle) continue;
      // Ancestors of an open modal dialog or popover do not fade it.
      const opacity = inTopLayer || hasNoBox(ancStyle) ? 1 : readOpacity(ancStyle);
      if (opacity <= 0) return null;
      const rawBackground = readStyleProperty(ancStyle, 'background-color');
      const parsedBackground = parseCssColor(rawBackground);
      let color = hasNoBox(ancStyle) ? TRANSPARENT : (parsedBackground ?? TRANSPARENT);
      if (backdropAlpha < 1) {
        // An unknown color space, or a gradient/image that is not backed by an opaque color: the
        // pixels behind the text cannot be derived from CSS colors.
        if (rawBackground && !parsedBackground) return null;
        const bgImage = readStyleProperty(ancStyle, 'background-image');
        if (bgImage && bgImage !== 'none' && color.a < 1) return null;
      }
      if (cursor === document.body && isBodyBackgroundPropagated(ctx)) {
        // Painted on the page canvas, so the opacity of <body> does not fade it.
        canvasBackground = color;
        color = TRANSPARENT;
      } else if (canvasBackground && cursor === document.documentElement) {
        color = canvasBackground;
      }
      const cursorPosition = readStyleProperty(ancStyle, 'position');
      if (cursorPosition === 'fixed' || cursorPosition === 'absolute') {
        inTopLayer ||= isTopLayerElement(cursor);
      }
      backdropAlpha = (backdropAlpha + color.a * (1 - backdropAlpha)) * opacity;
      effectiveOpacity *= opacity;
      levels.push({ color, opacity });
    }

    const canvas = backdropAlpha < 1 ? resolveCanvasColor(ctx) : WHITE_CANVAS;
    /** The pixel that results from painting `pixel` in the element, rounded to 8-bit channels. */
    const render = (pixel: RgbaColor): { r: number; g: number; b: number } => {
      let current = pixel;
      for (const { color, opacity } of levels) {
        current = compositeOver(current, color);
        current = { ...current, a: current.a * opacity };
      }
      const { r, g, b } = compositeOver(current, canvas);
      return { r: Math.round(r), g: Math.round(g), b: Math.round(b) };
    };
    const bgOpaque = render(TRANSPARENT);
    const fgOpaque = render(fgRaw);

    const fontSizePx = round1(parseFontSizePx(readStyleProperty(style, 'font-size')));
    const isLargeText =
      fontSizePx >= 24 ||
      (fontSizePx >= 18.66 && isBoldFontWeight(readStyleProperty(style, 'font-weight')));
    const requiredRatio = isLargeText ? 3 : 4.5;

    const rawRatio = contrastRatio(fgOpaque, bgOpaque);
    if (rawRatio >= requiredRatio) return null;

    const flooredRatio = Math.floor(rawRatio * 100) / 100;
    const foregroundColor = rgbToHex(fgOpaque);
    const backgroundColor = rgbToHex(bgOpaque);
    const suggestion = suggestCompliantColor(
      fgOpaque,
      bgOpaque,
      (candidate) => contrastRatio(render({ ...candidate, a: 1 }), bgOpaque),
      requiredRatio,
    );
    const suggestedColor = suggestion.hex;
    const selector = ctx.getSelector(el);
    const reactSource = ctx.getReact(el);

    const issue: ContrastIssue = {
      type: 'contrast',
      selector,
      foregroundColor,
      backgroundColor,
      contrastRatio: flooredRatio,
      requiredRatio,
      fontSizePx,
      isLargeText,
      suggestedColor,
      textSample,
      ...(reactSource ? { reactSource } : {}),
      message: `${selector} text contrast is ${flooredRatio.toFixed(2)}:1 (${foregroundColor} on ${backgroundColor}), below WCAG AA ${requiredRatio}:1${isLargeText ? ' (large text)' : ''}.`,
      suggestedFix: suggestion.reachable
        ? `Change color on ${selector} from ${foregroundColor} to ${suggestedColor} (meets >= ${requiredRatio}:1 on ${backgroundColor}).`
        : `Raise the opacity of ${selector} or its ancestors (combined opacity is ${Math.round(effectiveOpacity * 100)}%): no text color reaches ${requiredRatio}:1 on ${backgroundColor} at this opacity.`,
    };
    if (includeRefs) {
      attachNonEnumerable(issue, 'elementRef', makeElementWeakRef(el));
    }
    return issue;
  };

  const scanLayoutSync = (
    options: LayoutScanOptions = {},
    clsHistory: ClsIssue[] = [],
    includeRefs = true,
    clsTotalOverride?: number,
  ): LayoutReport => {
    if (!isBrowser()) {
      return scanLayoutSyncInner(options, clsHistory, includeRefs, clsTotalOverride);
    }
    return withIgnoreSelectors(options.ignoreSelectors, () =>
      scanLayoutSyncInner(options, clsHistory, includeRefs, clsTotalOverride),
    );
  };

  const scanLayoutSyncInner = (
    options: LayoutScanOptions,
    clsHistory: ClsIssue[],
    includeRefs: boolean,
    clsTotalOverride?: number,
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
        touchTargets: [],
        contrast: [],
        totalIssues: 0,
      };
    }

    const root = options.root ?? document;
    const overflowTolerance = options.overflowTolerance ?? 1;
    const minZIndexThreshold = options.minZIndexThreshold ?? 50;
    const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
    const checkTouchTargets = options.checkTouchTargets !== false;
    const checkContrast = options.checkContrast !== false;

    const viewportWidth =
      document.documentElement?.clientWidth || window.innerWidth || 0;
    const viewportHeight =
      document.documentElement?.clientHeight || window.innerHeight || 0;
    const minTouchTargetPx = resolveMinTouchTargetPx(
      viewportWidth,
      options.minTouchTargetPx,
    );

    const ctx = createScanContext();
    const flaggedOverflows = new WeakMap<Element, number>();
    const contentCandidates: ContentOverflowCandidate[] = [];
    const boxOverflowElements: Element[] = [];
    const excludedExtents: ExcludedExtent[] = [];
    const recordExcluded = (el: Element, hidden: boolean): void => {
      if (viewportWidth <= 0) return;
      const right = measureRightExtent(el, ctx);
      if (right > viewportWidth + overflowTolerance) excludedExtents.push({ el, right, hidden });
    };

    const overflow: OverflowIssue[] = [];
    const sticky: StickyIssue[] = [];
    const stacking: StackingIssue[] = [];
    const interactiveCandidates: InteractiveCandidate[] = [];
    const contrast: ContrastIssue[] = [];

    walkElements(root, maxDepth, (el) => {
      if (el === document.documentElement || el === document.body) return;

      const style = ctx.getStyle(el);
      if (!style) return;
      if (!isVisibleElement(el, style, ctx)) {
        if (isInvisibleBox(el, style, ctx)) recordExcluded(el, true);
        return;
      }
      if (isInvisibleBox(el, style, ctx)) recordExcluded(el, true);

      const ovIssue = inspectOverflowForElement(
        el,
        style,
        viewportWidth,
        overflowTolerance,
        ctx,
        flaggedOverflows,
        includeRefs,
      );
      if (ovIssue) {
        overflow.push(ovIssue);
        boxOverflowElements.push(el);
      } else {
        collectContentOverflowCandidate(
          el,
          style,
          viewportWidth,
          overflowTolerance,
          ctx,
          contentCandidates,
        );
      }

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

      if (checkTouchTargets) {
        collectTouchCandidate(el, style, ctx, interactiveCandidates);
      }

      if (checkContrast) {
        const contrastIssue = inspectContrastForElement(el, style, ctx, includeRefs);
        if (contrastIssue) contrast.push(contrastIssue);
      }
    }, (ignoredEl) => recordExcluded(ignoredEl, false));

    const contentResult = resolveContentOverflows(
      contentCandidates,
      boxOverflowElements,
      excludedExtents,
      viewportWidth,
      overflowTolerance,
      ctx,
      flaggedOverflows,
      includeRefs,
    );
    overflow.push(...contentResult.issues);
    if (overflow.length === 0 && root === document) {
      const documentIssue = inspectDocumentOverflow(
        viewportWidth,
        overflowTolerance,
        ctx,
        excludedExtents,
      );
      if (documentIssue) overflow.push(documentIssue);
    }

    const touchTargets = checkTouchTargets
      ? buildTouchTargetIssues(interactiveCandidates, minTouchTargetPx, ctx, includeRefs)
      : [];

    // `startLayoutScan` keeps only the most recent shifts but tracks the exact session-window
    // maximum separately, so it passes that total in.
    const clsTotal =
      typeof clsTotalOverride === 'number' && Number.isFinite(clsTotalOverride)
        ? Math.max(clsTotalOverride, computeClsScore(clsHistory))
        : computeClsScore(clsHistory);

    return {
      url: window.location?.href ?? 'about:blank',
      timestamp: Date.now(),
      viewport: { width: viewportWidth, height: viewportHeight },
      clsTotal,
      cls: [...clsHistory],
      overflow,
      sticky,
      stacking,
      touchTargets,
      contrast,
      ...(contentResult.omitted > 0 ? { omittedContentOverflows: contentResult.omitted } : {}),
      totalIssues:
        overflow.length +
        sticky.length +
        stacking.length +
        clsHistory.length +
        touchTargets.length +
        contrast.length,
    };
  };

  const findOverflowElements = (
    rootNode?: Element | Document,
    tolerance = 1,
    maxDepth = DEFAULT_MAX_DEPTH,
  ): OverflowIssue[] => {
    if (!isBrowser()) return [];
    const root = rootNode ?? document;
    const viewportWidth =
      document.documentElement?.clientWidth || window.innerWidth || 0;
    if (viewportWidth <= 0) return [];

    const ctx = createScanContext();
    const flaggedOverflows = new WeakMap<Element, number>();
    const issues: OverflowIssue[] = [];
    const candidates: ContentOverflowCandidate[] = [];
    const boxElements: Element[] = [];
    const excluded: ExcludedExtent[] = [];
    const recordExcluded = (el: Element, hidden: boolean): void => {
      if (viewportWidth <= 0) return;
      const right = measureRightExtent(el, ctx);
      if (right > viewportWidth + tolerance) excluded.push({ el, right, hidden });
    };

    walkElements(root, maxDepth, (el) => {
      if (el === document.documentElement || el === document.body) return;
      const style = ctx.getStyle(el);
      if (!style) return;
      if (!isVisibleElement(el, style, ctx)) {
        if (isInvisibleBox(el, style, ctx)) recordExcluded(el, true);
        return;
      }
      if (isInvisibleBox(el, style, ctx)) recordExcluded(el, true);
      const issue = inspectOverflowForElement(
        el,
        style,
        viewportWidth,
        tolerance,
        ctx,
        flaggedOverflows,
        true,
      );
      if (issue) {
        issues.push(issue);
        boxElements.push(el);
      } else {
        collectContentOverflowCandidate(el, style, viewportWidth, tolerance, ctx, candidates);
      }
    }, (ignoredEl) => recordExcluded(ignoredEl, false));

    issues.push(
      ...resolveContentOverflows(
        candidates,
        boxElements,
        excluded,
        viewportWidth,
        tolerance,
        ctx,
        flaggedOverflows,
        true,
      ).issues,
    );
    if (issues.length === 0 && root === document) {
      const documentIssue = inspectDocumentOverflow(viewportWidth, tolerance, ctx, excluded);
      if (documentIssue) issues.push(documentIssue);
    }

    return issues;
  };

  const findBrokenSticky = (
    rootNode?: Element | Document,
    maxDepth = DEFAULT_MAX_DEPTH,
  ): StickyIssue[] => {
    if (!isBrowser()) return [];
    const root = rootNode ?? document;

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
    rootNode?: Element | Document,
    maxDepth = DEFAULT_MAX_DEPTH,
    minZIndexThreshold = 50,
  ): StackingIssue[] => {
    if (!isBrowser()) return [];
    const root = rootNode ?? document;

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

  const findSmallTouchTargets = (
    rootNode?: Element | Document,
    minTouchTargetPx?: number,
    maxDepth = DEFAULT_MAX_DEPTH,
  ): TouchTargetIssue[] => {
    if (!isBrowser()) return [];
    const root = rootNode ?? document;

    const viewportWidth =
      document.documentElement?.clientWidth || window.innerWidth || 0;
    const minRequired = resolveMinTouchTargetPx(viewportWidth, minTouchTargetPx);
    const ctx = createScanContext();
    const candidates: InteractiveCandidate[] = [];

    walkElements(root, maxDepth, (el) => {
      if (el === document.documentElement || el === document.body) return;
      const style = ctx.getStyle(el);
      if (!style || !isVisibleElement(el, style, ctx)) return;
      collectTouchCandidate(el, style, ctx, candidates);
    });

    return buildTouchTargetIssues(candidates, minRequired, ctx, true);
  };

  const findLowContrastElements = (
    rootNode?: Element | Document,
    maxDepth = DEFAULT_MAX_DEPTH,
  ): ContrastIssue[] => {
    if (!isBrowser()) return [];
    const root = rootNode ?? document;

    const ctx = createScanContext();
    const issues: ContrastIssue[] = [];

    walkElements(root, maxDepth, (el) => {
      if (el === document.documentElement || el === document.body) return;
      const style = ctx.getStyle(el);
      if (!style || !isVisibleElement(el, style, ctx)) return;
      const issue = inspectContrastForElement(el, style, ctx, true);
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
    // Fail fast on invalid ignore selectors before waiting for CLS.
    compileIgnoreSelectors(input.ignoreSelectors);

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
      const waitMs =
        typeof input.waitForClsMs === 'number' &&
        Number.isFinite(input.waitForClsMs) &&
        input.waitForClsMs > 0
          ? input.waitForClsMs
          : 0;
      if (waitMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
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
    withIgnoreSelectors(input.ignoreSelectors, () => {
      for (const entry of collectedRaw) {
        const formatted = formatClsEntry(entry, clsCtx, false);
        if (formatted) clsIssues.push(formatted);
      }
    });

    return scanLayoutSync(
      {
        overflowTolerance: input.overflowTolerance,
        minZIndexThreshold: input.minZIndexThreshold,
        maxDepth: input.maxDepth,
        checkTouchTargets: input.checkTouchTargets,
        checkContrast: input.checkContrast,
        minTouchTargetPx: input.minTouchTargetPx,
        ...(Array.isArray(input.ignoreSelectors) ? { ignoreSelectors: input.ignoreSelectors } : {}),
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
    findSmallTouchTargets,
    findLowContrastElements,
    computeClsScore,
    formatClsEntry,
    compileIgnoreSelectors,
    withIgnoreSelectors,
    createScanContext,
    scanLayoutSync,
    auditPageInBrowser,
  };
}

export const layoutEngine = createLayoutEngine();
