import { formatForAgent } from './core/agent-format';
import type {
  ClsIssue,
  ClsSourceInfo,
  LayoutReport,
  OverflowIssue,
  PageLike,
  PlaywrightAuditOptions,
  ReactSourceInfo,
  StackingContextInfo,
  StackingIssue,
  StickyIssue,
} from './types';

interface EvaluatorInput {
  overflowTolerance: number;
  minZIndexThreshold: number;
  maxDepth: number;
  waitForClsMs: number;
}

/**
 * Self-contained browser evaluation function serialized by Playwright/Puppeteer `page.evaluate`.
 * Must not reference any outer module imports or closures.
 */
async function evaluatePageLayoutInBrowser(input: EvaluatorInput): Promise<LayoutReport> {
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
  const FLEX_OR_GRID = new Set(['flex', 'inline-flex', 'grid', 'inline-grid']);
  const OVERFLOW_BLOCKERS = new Set(['hidden', 'clip', 'auto', 'scroll']);
  const CONTAIN_RE = /\b(layout|paint|strict|content)\b/i;
  const WILL_CHANGE_RE =
    /\b(transform|opacity|filter|backdrop-filter|z-index|perspective|clip-path|mask|mix-blend-mode|isolation|translate|scale|rotate)\b/i;
  const CONTAINER_TYPE_RE = /\b(size|inline-size)\b/i;

  const isIgnored = (el: Element | null | undefined): boolean => {
    if (!el) return true;
    if (IGNORED_TAGS.has(el.tagName.toUpperCase())) return true;
    if (typeof el.closest === 'function' && el.closest('[data-layout-scan-ignore]')) {
      return true;
    }
    return false;
  };

  const readProp = (style: CSSStyleDeclaration, prop: string): string => {
    const val = style.getPropertyValue(prop);
    if (val) return val.trim();
    const camel = prop.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    const raw = (style as unknown as Record<string, unknown>)[camel];
    return typeof raw === 'string' ? raw.trim() : '';
  };

  const getStyle = (el: Element): CSSStyleDeclaration | null => {
    try {
      return window.getComputedStyle(el);
    } catch {
      return null;
    }
  };

  const isVisible = (el: Element, style: CSSStyleDeclaration | null): boolean => {
    if (!style) return false;
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    ) {
      return false;
    }
    if (style.display === 'contents') return true;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  };

  const getSelector = (el: Element | null | undefined): string => {
    if (!el) return 'unknown';
    const parts: string[] = [];
    let current: Element | null = el;
    let steps = 0;

    while (current && current.nodeType === 1 && steps < 4) {
      const tag = current.tagName.toLowerCase();
      if (current.id) {
        parts.unshift(`#${current.id}`);
        break;
      }
      let seg = tag;
      const classes =
        typeof current.className === 'string'
          ? current.className.trim().split(/\s+/).filter(Boolean).slice(0, 2)
          : [];
      if (classes.length > 0) {
        seg += classes.map((c) => `.${c}`).join('');
      } else if (current.parentElement && tag !== 'html' && tag !== 'body') {
        const siblings = Array.from(current.parentElement.children).filter(
          (c) => c.tagName === current?.tagName,
        );
        if (siblings.length > 1) {
          seg += `:nth-of-type(${siblings.indexOf(current) + 1})`;
        }
      }
      parts.unshift(seg);
      if (tag === 'body' || tag === 'html') break;
      current = current.parentElement;
      steps++;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  };

  interface FiberLike {
    type?: unknown;
    return?: FiberLike | null;
    _debugSource?: { fileName?: string; lineNumber?: number; columnNumber?: number };
    _debugOwner?: FiberLike | null;
  }

  const extractReact = (el: Element | null | undefined): ReactSourceInfo | undefined => {
    if (!el || typeof el !== 'object') return undefined;
    const key = Object.keys(el).find(
      (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
    );
    if (!key) return undefined;
    const host = (el as unknown as Record<string, unknown>)[key] as FiberLike | undefined;
    if (!host || typeof host !== 'object') return undefined;

    let cursor: FiberLike | null | undefined = host;
    let guard = 0;
    while (cursor && guard < 40) {
      const t = cursor.type as
        | {
            displayName?: string;
            name?: string;
            render?: { displayName?: string; name?: string };
            type?: { displayName?: string; name?: string };
          }
        | string
        | undefined;
      let name: string | undefined;
      if (typeof t === 'function') {
        name = (t as { displayName?: string; name?: string }).displayName || (t as { name?: string }).name;
      } else if (t && typeof t === 'object') {
        name =
          t.displayName ||
          t.name ||
          t.render?.displayName ||
          t.render?.name ||
          t.type?.displayName ||
          t.type?.name;
      }
      if (name) {
        const src =
          cursor._debugSource ??
          cursor._debugOwner?._debugSource ??
          host._debugSource ??
          host._debugOwner?._debugSource;
        return {
          componentName: name,
          ...(src?.fileName ? { fileName: src.fileName } : {}),
          ...(typeof src?.lineNumber === 'number' ? { lineNumber: src.lineNumber } : {}),
          ...(typeof src?.columnNumber === 'number' ? { columnNumber: src.columnNumber } : {}),
        };
      }
      cursor = cursor.return;
      guard++;
    }
    return undefined;
  };

  const parseZ = (val: string): number | null => {
    if (!val || val === 'auto') return null;
    const num = Number(val);
    return Number.isInteger(num) ? num : null;
  };

  const getStackingTrigger = (
    style: CSSStyleDeclaration,
    parentStyle: CSSStyleDeclaration | null,
  ): { reason: string; property: string; value: string } | null => {
    const pos = readProp(style, 'position');
    const zIndex = readProp(style, 'z-index') || 'auto';
    const numZ = parseZ(zIndex);

    if (pos === 'fixed') {
      return { reason: 'position: fixed creates a stacking context', property: 'position', value: 'fixed' };
    }
    if (pos === 'sticky') {
      return { reason: 'position: sticky creates a stacking context', property: 'position', value: 'sticky' };
    }
    if (pos && pos !== 'static' && numZ !== null) {
      return { reason: `positioned element with z-index: ${zIndex}`, property: 'z-index', value: zIndex };
    }
    const pDisplay = parentStyle ? readProp(parentStyle, 'display') : '';
    if (FLEX_OR_GRID.has(pDisplay) && numZ !== null) {
      return { reason: `flex/grid child with z-index: ${zIndex}`, property: 'z-index', value: zIndex };
    }
    const opacityRaw = readProp(style, 'opacity');
    if (opacityRaw !== '') {
      const op = Number.parseFloat(opacityRaw);
      if (!Number.isNaN(op) && op < 1) {
        return { reason: `opacity: ${opacityRaw} (< 1) creates a stacking context`, property: 'opacity', value: opacityRaw };
      }
    }

    const nonNone: Array<[string[], string]> = [
      [['transform'], 'transform'],
      [['translate'], 'translate'],
      [['scale'], 'scale'],
      [['rotate'], 'rotate'],
      [['filter'], 'filter'],
      [['backdrop-filter', '-webkit-backdrop-filter'], 'backdrop-filter'],
      [['perspective'], 'perspective'],
      [['clip-path'], 'clip-path'],
      [['mask', 'mask-image', '-webkit-mask', '-webkit-mask-image'], 'mask'],
      [['view-transition-name'], 'view-transition-name'],
    ];
    for (const [props, label] of nonNone) {
      for (const p of props) {
        const v = readProp(style, p);
        if (v && v !== 'none') {
          return { reason: `${label} creates a stacking context`, property: label, value: v };
        }
      }
    }

    if (readProp(style, 'isolation') === 'isolate') {
      return { reason: 'isolation: isolate creates a stacking context', property: 'isolation', value: 'isolate' };
    }
    const blend = readProp(style, 'mix-blend-mode');
    if (blend && blend !== 'normal') {
      return { reason: `mix-blend-mode: ${blend} creates a stacking context`, property: 'mix-blend-mode', value: blend };
    }
    const contain = readProp(style, 'contain');
    if (contain && CONTAIN_RE.test(contain)) {
      return { reason: `contain: ${contain} creates a stacking context`, property: 'contain', value: contain };
    }
    const willChange = readProp(style, 'will-change');
    if (willChange && willChange !== 'auto' && WILL_CHANGE_RE.test(willChange)) {
      return { reason: `will-change: ${willChange} creates a stacking context`, property: 'will-change', value: willChange };
    }
    const containerType = readProp(style, 'container-type');
    if (containerType && CONTAINER_TYPE_RE.test(containerType)) {
      return { reason: `container-type: ${containerType} creates a stacking context`, property: 'container-type', value: containerType };
    }
    if (readProp(style, 'transform-style') === 'preserve-3d') {
      return { reason: 'transform-style: preserve-3d creates a stacking context', property: 'transform-style', value: 'preserve-3d' };
    }
    return null;
  };

  const overflow: OverflowIssue[] = [];
  const sticky: StickyIssue[] = [];
  const stacking: StackingIssue[] = [];
  const cls: ClsIssue[] = [];

  const viewportWidth = document.documentElement?.clientWidth || window.innerWidth || 0;
  const viewportHeight = document.documentElement?.clientHeight || window.innerHeight || 0;

  const isClippedHorizontally = (el: Element): boolean => {
    let anc: Element | null = el.parentElement;
    while (anc && anc !== document.documentElement) {
      const s = getStyle(anc);
      if (s) {
        const ox = readProp(s, 'overflow-x') || readProp(s, 'overflow');
        if (OVERFLOW_BLOCKERS.has(ox)) {
          const r = anc.getBoundingClientRect();
          if (r.right <= viewportWidth + input.overflowTolerance && r.left >= -input.overflowTolerance) {
            return true;
          }
        }
      }
      anc = anc.parentElement;
    }
    return false;
  };

  const rootEl = document.documentElement;
  if (rootEl) {
    const stack: Array<{ el: Element; depth: number }> = [{ el: rootEl, depth: 0 }];
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) continue;
      const { el, depth } = current;
      if (isIgnored(el)) continue;

      if (el !== document.documentElement && el !== document.body) {
        const style = getStyle(el);
        if (style && isVisible(el, style)) {
          const selector = getSelector(el);
          const reactSource = extractReact(el);
          const rect = el.getBoundingClientRect();

          // Overflow check
          if (viewportWidth > 0 && (rect.width > 0 || rect.height > 0)) {
            const rightOv = rect.right - viewportWidth;
            const leftOv = -rect.left;
            if ((rightOv > input.overflowTolerance || leftOv > input.overflowTolerance) && !isClippedHorizontally(el)) {
              const overflowPx = Math.round(Math.max(rightOv, leftOv));
              const direction: OverflowIssue['direction'] =
                rightOv > input.overflowTolerance && leftOv > input.overflowTolerance
                  ? 'both'
                  : rightOv > input.overflowTolerance
                    ? 'right'
                    : 'left';
              overflow.push({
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
            }
          }

          // Sticky check
          const pos = readProp(style, 'position');
          if (pos === 'sticky') {
            const top = readProp(style, 'top');
            const bottom = readProp(style, 'bottom');
            const left = readProp(style, 'left');
            const right = readProp(style, 'right');
            if ((!top || top === 'auto') && (!bottom || bottom === 'auto') && (!left || left === 'auto') && (!right || right === 'auto')) {
              sticky.push({
                type: 'sticky',
                selector,
                reason: 'missing-inset',
                ...(reactSource ? { reactSource } : {}),
                message: `${selector} has position: sticky but all insets (top, bottom, left, right) are auto.`,
                suggestedFix: `Add an explicit inset such as top: 0 (or bottom/left/right) on ${selector}.`,
              });
            }

            let anc: Element | null = el.parentElement;
            while (anc && anc !== document.documentElement) {
              const ancStyle = getStyle(anc);
              if (ancStyle) {
                const checks = [
                  { prop: 'overflow', val: readProp(ancStyle, 'overflow') },
                  { prop: 'overflow-x', val: readProp(ancStyle, 'overflow-x') },
                  { prop: 'overflow-y', val: readProp(ancStyle, 'overflow-y') },
                ];
                const blocker = checks.find((c) => OVERFLOW_BLOCKERS.has(c.val));
                if (blocker) {
                  const blockingSelector = getSelector(anc);
                  const blockingReactSource = extractReact(anc);
                  sticky.push({
                    type: 'sticky',
                    selector,
                    reason: 'ancestor-overflow',
                    blockingSelector,
                    overflowProperty: blocker.prop,
                    overflowValue: blocker.val,
                    ...(reactSource ? { reactSource } : {}),
                    ...(blockingReactSource ? { blockingReactSource } : {}),
                    message:
                      blocker.val === 'hidden'
                        ? `${selector} (position: sticky) is blocked by ancestor ${blockingSelector} with ${blocker.prop}: hidden.`
                        : `${selector} (position: sticky) has ancestor ${blockingSelector} with ${blocker.prop}: ${blocker.val}.`,
                    suggestedFix:
                      blocker.val === 'hidden'
                        ? `Replace ${blocker.prop}: hidden with ${blocker.prop}: clip or remove overflow from ${blockingSelector}.`
                        : `Remove or adjust ${blocker.prop}: ${blocker.val} on ${blockingSelector}.`,
                  });
                  break;
                }
              }
              anc = anc.parentElement;
            }

            const parent = el.parentElement;
            if (parent && parent !== document.documentElement && parent !== document.body) {
              const pRect = parent.getBoundingClientRect();
              if ((pRect.height > 0 || rect.height > 0) && pRect.height > 0 && pRect.height <= rect.height + 1) {
                const parentSelector = getSelector(parent);
                sticky.push({
                  type: 'sticky',
                  selector,
                  reason: 'no-scroll-room',
                  blockingSelector: parentSelector,
                  ...(reactSource ? { reactSource } : {}),
                  message: `${selector} (${Math.round(rect.height)}px tall) fills its parent ${parentSelector} (${Math.round(pRect.height)}px tall), leaving zero scroll room.`,
                  suggestedFix: `Ensure ${parentSelector} is taller than ${selector}.`,
                });
              }
            }
          }

          // Trapped z-index check
          const numZ = parseZ(readProp(style, 'z-index'));
          const pStyle = el.parentElement ? getStyle(el.parentElement) : null;
          const pDisplay = pStyle ? readProp(pStyle, 'display') : '';
          const participates = (pos !== '' && pos !== 'static') || FLEX_OR_GRID.has(pDisplay);

          if (participates && numZ !== null && numZ >= input.minZIndexThreshold) {
            const chain: StackingContextInfo[] = [];
            let anc: Element | null = el.parentElement;
            while (anc && anc !== document.documentElement) {
              const ancStyle = getStyle(anc);
              if (ancStyle) {
                const ancParentStyle = anc.parentElement ? getStyle(anc.parentElement) : null;
                const trigger = getStackingTrigger(ancStyle, ancParentStyle);
                if (trigger) {
                  const ancZ = readProp(ancStyle, 'z-index') || 'auto';
                  const ancReact = extractReact(anc);
                  chain.push({
                    selector: getSelector(anc),
                    tagName: anc.tagName.toLowerCase(),
                    zIndex: ancZ,
                    numericZIndex: parseZ(ancZ),
                    reason: trigger.reason,
                    property: trigger.property,
                    value: trigger.value,
                    ...(ancReact ? { reactSource: ancReact } : {}),
                  });
                }
              }
              anc = anc.parentElement;
            }
            const trap = chain[0];
            if (trap && (trap.numericZIndex === null || trap.numericZIndex < numZ)) {
              stacking.push({
                type: 'stacking',
                selector,
                zIndex: numZ,
                trappedBySelector: trap.selector,
                trappedByReason: trap.reason,
                trappedByProperty: trap.property,
                trappedByValue: trap.value,
                trappedByZIndex: trap.zIndex,
                stackingChain: chain,
                ...(reactSource ? { reactSource } : {}),
                ...(trap.reactSource ? { trappedByReactSource: trap.reactSource } : {}),
                message: `${selector} (z-index: ${numZ}) is trapped inside ${trap.selector} (${trap.property}: ${trap.value}).`,
                suggestedFix: `Remove/move ${trap.property}: ${trap.value} from ${trap.selector} or portal ${selector} outside it.`,
              });
            }
          }
        }
      }

      if (depth < input.maxDepth) {
        const children = el.children;
        for (let i = children.length - 1; i >= 0; i--) {
          const child = children[i];
          if (child) stack.push({ el: child, depth: depth + 1 });
        }
      }
    }
  }

  // Optional wait for buffered/live CLS entries
  if (input.waitForClsMs > 0) {
    await new Promise<void>((resolve) => setTimeout(resolve, input.waitForClsMs));
  }

  if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
    const entries = performance.getEntriesByType('layout-shift') as Array<
      PerformanceEntry & {
        value?: number;
        hadRecentInput?: boolean;
        sources?: Array<{
          node?: Node | null;
          previousRect?: DOMRectReadOnly;
          currentRect?: DOMRectReadOnly;
        }>;
      }
    >;

    for (const entry of entries) {
      if (entry.hadRecentInput) continue;
      const value = typeof entry.value === 'number' ? entry.value : 0;
      if (value <= 0) continue;

      const rawSources = Array.isArray(entry.sources) ? entry.sources : [];
      const sources: ClsSourceInfo[] = [];
      for (const s of rawSources) {
        const node = s.node;
        if (node instanceof Element && isIgnored(node)) continue;
        const prev = s.previousRect
          ? { x: Math.round(s.previousRect.x), y: Math.round(s.previousRect.y), width: Math.round(s.previousRect.width), height: Math.round(s.previousRect.height) }
          : { x: 0, y: 0, width: 0, height: 0 };
        const curr = s.currentRect
          ? { x: Math.round(s.currentRect.x), y: Math.round(s.currentRect.y), width: Math.round(s.currentRect.width), height: Math.round(s.currentRect.height) }
          : { x: 0, y: 0, width: 0, height: 0 };
        const reactSource = node instanceof Element ? extractReact(node) : undefined;
        sources.push({
          selector: node instanceof Element ? getSelector(node) : 'unknown',
          previousRect: prev,
          currentRect: curr,
          dx: curr.x - prev.x,
          dy: curr.y - prev.y,
          ...(reactSource ? { reactSource } : {}),
        });
      }

      const primary = sources[0];
      cls.push({
        type: 'cls',
        value: Number(value.toFixed(4)),
        startTime: Math.round(entry.startTime),
        hadRecentInput: false,
        sources,
        message: `Layout shift score ${value.toFixed(4)}${primary ? ` (${primary.selector} dx=${primary.dx}px, dy=${primary.dy}px)` : ''}.`,
        suggestedFix: primary
          ? `Reserve explicit dimensions above ${primary.selector} before async content loads.`
          : 'Reserve explicit dimensions on async-loaded media and dynamic containers.',
      });
    }
  }

  const clsTotal = Number(cls.reduce((sum, item) => sum + item.value, 0).toFixed(4));

  return {
    url: window.location?.href ?? 'about:blank',
    timestamp: Date.now(),
    viewport: { width: viewportWidth, height: viewportHeight },
    clsTotal,
    cls,
    overflow,
    sticky,
    stacking,
    totalIssues: overflow.length + sticky.length + stacking.length + cls.length,
  };
}

/**
 * Evaluates layout geometry, stacking contexts, sticky blockers, horizontal overflow,
 * and buffered CLS directly inside a Playwright or Puppeteer `Page` without requiring
 * `layout-scan` to be bundled inside the target application.
 */
export async function auditPageLayout(
  page: PageLike,
  options: PlaywrightAuditOptions = {},
): Promise<LayoutReport> {
  const input: EvaluatorInput = {
    overflowTolerance: options.overflowTolerance ?? 1,
    minZIndexThreshold: options.minZIndexThreshold ?? 10,
    maxDepth: options.maxDepth ?? 50,
    waitForClsMs: options.waitForClsMs ?? 0,
  };

  const report = await page.evaluate(evaluatePageLayoutInBrowser, input);
  if ((!report.url || report.url === 'about:blank') && typeof page.url === 'function') {
    const pageUrl = page.url();
    if (pageUrl) {
      report.url = pageUrl;
    }
  }
  return report;
}

/**
 * Runs `auditPageLayout(page, options)` and throws a structured, agent-ready `Error`
 * if any enabled failure category violates its threshold.
 */
export async function expectNoLayoutBugs(
  page: PageLike,
  options: PlaywrightAuditOptions = {},
): Promise<LayoutReport> {
  const report = await auditPageLayout(page, options);
  const failOn = options.failOn ?? {};
  const maxCls = options.maxCls ?? 0.1;

  const checkOverflow = failOn.overflow !== false;
  const checkSticky = failOn.sticky !== false;
  const checkStacking = failOn.stacking !== false;
  const checkCls = failOn.cls !== false;

  const hasOverflowFailure = checkOverflow && report.overflow.length > 0;
  const hasStickyFailure = checkSticky && report.sticky.length > 0;
  const hasStackingFailure = checkStacking && report.stacking.length > 0;
  const hasClsFailure =
    checkCls &&
    (maxCls === 0 ? report.clsTotal > 0 : report.clsTotal > maxCls);

  if (hasOverflowFailure || hasStickyFailure || hasStackingFailure || hasClsFailure) {
    throw new Error(`Layout bugs detected:\n\n${formatForAgent(report)}`);
  }

  return report;
}

export type { LayoutReport, PageLike, PlaywrightAuditOptions } from './types';
