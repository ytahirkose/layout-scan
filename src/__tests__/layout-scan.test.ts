import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  diagnoseStackingContext,
  extractReactSource,
  findBrokenSticky,
  findOverflowElements,
  findTrappedZIndexElements,
  formatForAgent,
  getStackingContextReason,
  isBrowser,
  isIgnoredElement,
  isVisibleElement,
  observeLayoutShifts,
  scanLayout,
  startLayoutScan,
  stopLayoutScan,
} from '../index';
import { auditPageLayout, expectNoLayoutBugs } from '../playwright';
import { runCli } from '../cli';
import type { LayoutReport, PageLike } from '../types';

function mockRect(
  el: Element,
  rect: Partial<{
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
    height: number;
    x: number;
    y: number;
  }>,
): void {
  const width = rect.width ?? ((rect.right ?? 100) - (rect.left ?? 0));
  const height = rect.height ?? ((rect.bottom ?? 40) - (rect.top ?? 0));
  const left = rect.left ?? rect.x ?? 0;
  const top = rect.top ?? rect.y ?? 0;
  const right = rect.right ?? left + width;
  const bottom = rect.bottom ?? top + height;

  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: left,
      y: top,
      left,
      top,
      right,
      bottom,
      width,
      height,
      toJSON: () => ({}),
    }),
  });
}

describe('layout-scan', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    Object.defineProperty(document.documentElement, 'clientWidth', {
      configurable: true,
      value: 375,
    });
    Object.defineProperty(document.documentElement, 'clientHeight', {
      configurable: true,
      value: 812,
    });
  });

  afterEach(() => {
    stopLayoutScan();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('detects all 15+ W3C CSS stacking-context triggers via getStackingContextReason', () => {
    const cases: Array<{
      name: string;
      style: Partial<CSSStyleDeclaration>;
      parentStyle?: Partial<CSSStyleDeclaration>;
      expectedProp: string;
    }> = [
      { name: 'fixed', style: { position: 'fixed' }, expectedProp: 'position' },
      { name: 'sticky', style: { position: 'sticky' }, expectedProp: 'position' },
      {
        name: 'positioned+zIndex',
        style: { position: 'relative', zIndex: '5' },
        expectedProp: 'z-index',
      },
      {
        name: 'flex-child+zIndex',
        style: { position: 'static', zIndex: '2' },
        parentStyle: { display: 'flex' },
        expectedProp: 'z-index',
      },
      {
        name: 'grid-child+zIndex',
        style: { position: 'static', zIndex: '3' },
        parentStyle: { display: 'grid' },
        expectedProp: 'z-index',
      },
      { name: 'opacity<1', style: { opacity: '0.95' }, expectedProp: 'opacity' },
      {
        name: 'transform',
        style: { transform: 'translateZ(0)' },
        expectedProp: 'transform',
      },
      { name: 'filter', style: { filter: 'blur(4px)' }, expectedProp: 'filter' },
      {
        name: 'backdrop-filter',
        style: { backdropFilter: 'blur(8px)' } as Partial<CSSStyleDeclaration>,
        expectedProp: 'backdrop-filter',
      },
      {
        name: 'perspective',
        style: { perspective: '500px' },
        expectedProp: 'perspective',
      },
      {
        name: 'clip-path',
        style: { clipPath: 'circle(50%)' },
        expectedProp: 'clip-path',
      },
      { name: 'mask', style: { mask: 'url(#m)' }, expectedProp: 'mask' },
      {
        name: 'isolation',
        style: { isolation: 'isolate' },
        expectedProp: 'isolation',
      },
      {
        name: 'mix-blend-mode',
        style: { mixBlendMode: 'multiply' },
        expectedProp: 'mix-blend-mode',
      },
      { name: 'contain', style: { contain: 'layout paint' }, expectedProp: 'contain' },
      {
        name: 'will-change',
        style: { willChange: 'transform, opacity' },
        expectedProp: 'will-change',
      },
    ];

    const el = document.createElement('div');
    const makeStyle = (overrides: Partial<CSSStyleDeclaration>) =>
      ({
        position: 'static',
        zIndex: 'auto',
        opacity: '1',
        transform: 'none',
        filter: 'none',
        backdropFilter: 'none',
        perspective: 'none',
        clipPath: 'none',
        mask: 'none',
        isolation: 'auto',
        mixBlendMode: 'normal',
        contain: 'none',
        willChange: 'auto',
        display: 'block',
        getPropertyValue: (prop: string) => {
          const camel = prop.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
          const val = (overrides as Record<string, unknown>)[camel];
          return typeof val === 'string' ? val : '';
        },
        ...overrides,
      }) as unknown as CSSStyleDeclaration;

    for (const c of cases) {
      const result = getStackingContextReason(
        el,
        makeStyle(c.style),
        c.parentStyle ? makeStyle(c.parentStyle) : null,
      );
      expect(result, `Expected trigger for ${c.name}`).not.toBeNull();
      expect(result?.property).toBe(c.expectedProp);
    }

    const plain = getStackingContextReason(el, makeStyle({}), makeStyle({}));
    expect(plain).toBeNull();
  });

  it('diagnoses trapped z-index chain and identifies nearest trapping ancestor', () => {
    const outer = document.createElement('section');
    outer.id = 'outer-shell';
    outer.style.position = 'relative';
    outer.style.zIndex = '1';

    const card = document.createElement('div');
    card.className = 'card-wrapper';
    card.style.transform = 'translateY(0px)';

    const modal = document.createElement('div');
    modal.id = 'dropdown-menu';
    modal.style.position = 'absolute';
    modal.style.zIndex = '9999';

    card.appendChild(modal);
    outer.appendChild(card);
    document.body.appendChild(outer);

    mockRect(outer, { width: 300, height: 200 });
    mockRect(card, { width: 300, height: 200 });
    mockRect(modal, { width: 200, height: 120 });

    const diag = diagnoseStackingContext(modal);
    expect(diag.elementSelector).toBe('#dropdown-menu');
    expect(diag.numericZIndex).toBe(9999);
    expect(diag.trappedBy?.selector).toBe('#outer-shell > div.card-wrapper');
    expect(diag.trappedBy?.property).toBe('transform');
    expect(diag.stackingChain).toHaveLength(2);
    expect(diag.stackingChain[1]?.selector).toBe('#outer-shell');
  });

  it('returns trappedBy: null when element participates in root stacking context', () => {
    const wrapper = document.createElement('div');
    const modal = document.createElement('div');
    modal.id = 'root-modal';
    modal.style.position = 'fixed';
    modal.style.zIndex = '50';

    wrapper.appendChild(modal);
    document.body.appendChild(wrapper);
    mockRect(modal, { width: 300, height: 300 });

    const diag = diagnoseStackingContext(modal);
    expect(diag.trappedBy).toBeNull();
    expect(diag.stackingChain).toHaveLength(0);
  });

  it('findTrappedZIndexElements catches high z-index traps and skips valid lower child modals', () => {
    const trappedParent = document.createElement('div');
    trappedParent.id = 'opacity-card';
    trappedParent.style.opacity = '0.9';
    const trappedChild = document.createElement('div');
    trappedChild.id = 'trapped-tooltip';
    trappedChild.style.position = 'absolute';
    trappedChild.style.zIndex = '50';
    trappedParent.appendChild(trappedChild);

    const validModal = document.createElement('div');
    validModal.id = 'valid-modal';
    validModal.style.position = 'fixed';
    validModal.style.zIndex = '100';
    const innerClose = document.createElement('button');
    innerClose.id = 'close-btn';
    innerClose.style.position = 'relative';
    innerClose.style.zIndex = '10';
    validModal.appendChild(innerClose);

    document.body.append(trappedParent, validModal);
    mockRect(trappedParent, { width: 200, height: 100 });
    mockRect(trappedChild, { width: 100, height: 40 });
    mockRect(validModal, { width: 300, height: 300 });
    mockRect(innerClose, { width: 32, height: 32 });

    const issues = findTrappedZIndexElements(document);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.selector).toBe('#trapped-tooltip');
    expect(issues[0]?.trappedBySelector).toBe('#opacity-card');
    expect(issues[0]?.trappedByProperty).toBe('opacity');
  });

  it('findBrokenSticky detects ancestor overflow: hidden, overflow: clip, and missing inset', () => {
    const hiddenWrapper = document.createElement('div');
    hiddenWrapper.id = 'hidden-wrap';
    hiddenWrapper.style.overflow = 'hidden';

    const stickyWithHidden = document.createElement('header');
    stickyWithHidden.id = 'sticky-header';
    stickyWithHidden.style.position = 'sticky';
    stickyWithHidden.style.top = '0px';
    hiddenWrapper.appendChild(stickyWithHidden);

    const clipWrapper = document.createElement('div');
    clipWrapper.id = 'clip-wrap';
    clipWrapper.style.overflowX = 'clip';

    const stickyNoInset = document.createElement('aside');
    stickyNoInset.id = 'sticky-no-inset';
    stickyNoInset.style.position = 'sticky';
    clipWrapper.appendChild(stickyNoInset);

    document.body.append(hiddenWrapper, clipWrapper);
    mockRect(hiddenWrapper, { width: 375, height: 1000 });
    mockRect(stickyWithHidden, { width: 375, height: 60 });
    mockRect(clipWrapper, { width: 375, height: 1000 });
    mockRect(stickyNoInset, { width: 375, height: 60 });

    const issues = findBrokenSticky(document);
    const hiddenIssue = issues.find(
      (i) => i.selector === '#sticky-header' && i.reason === 'ancestor-overflow',
    );
    const missingInsetIssue = issues.find(
      (i) => i.selector === '#sticky-no-inset' && i.reason === 'missing-inset',
    );
    const clipIssue = issues.find(
      (i) => i.selector === '#sticky-no-inset' && i.reason === 'ancestor-overflow',
    );

    expect(hiddenIssue?.blockingSelector).toBe('#hidden-wrap');
    expect(hiddenIssue?.overflowValue).toBe('hidden');
    expect(hiddenIssue?.suggestedFix).toContain('clip');
    expect(missingInsetIssue).toBeDefined();
    expect(clipIssue?.overflowValue).toBe('clip');
    expect(clipIssue?.message).toContain('does not create a scroll container');
  });

  it('findBrokenSticky detects zero scroll room when parent height <= sticky height', () => {
    const tightParent = document.createElement('div');
    tightParent.id = 'tight-parent';
    const stickyEl = document.createElement('div');
    stickyEl.id = 'tight-sticky';
    stickyEl.style.position = 'sticky';
    stickyEl.style.top = '0px';

    tightParent.appendChild(stickyEl);
    document.body.appendChild(tightParent);

    mockRect(tightParent, { width: 375, height: 64 });
    mockRect(stickyEl, { width: 375, height: 64 });

    const issues = findBrokenSticky(document);
    expect(issues.some((i) => i.reason === 'no-scroll-room')).toBe(true);
  });

  it('findOverflowElements catches viewport overflow and excludes overflow-x clipped descendants', () => {
    const badBanner = document.createElement('div');
    badBanner.id = 'wide-banner';
    document.body.appendChild(badBanner);
    mockRect(badBanner, { left: 0, right: 480, width: 480, height: 60 });

    const clippedContainer = document.createElement('div');
    clippedContainer.id = 'carousel-shell';
    clippedContainer.style.overflowX = 'hidden';
    const innerTrack = document.createElement('div');
    innerTrack.id = 'carousel-track';
    clippedContainer.appendChild(innerTrack);
    document.body.appendChild(clippedContainer);

    mockRect(clippedContainer, { left: 0, right: 375, width: 375, height: 120 });
    mockRect(innerTrack, { left: 0, right: 900, width: 900, height: 120 });

    const issues = findOverflowElements(document, 1);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.selector).toBe('#wide-banner');
    expect(issues[0]?.overflowPx).toBe(105);
    expect(issues[0]?.direction).toBe('right');
  });

  it('isVisibleElement filters display:none, visibility:hidden, and zero-rect elements', () => {
    const hiddenDisplay = document.createElement('div');
    hiddenDisplay.style.display = 'none';
    mockRect(hiddenDisplay, { width: 100, height: 40 });

    const hiddenVis = document.createElement('div');
    hiddenVis.style.visibility = 'hidden';
    mockRect(hiddenVis, { width: 100, height: 40 });

    const zeroRect = document.createElement('div');
    mockRect(zeroRect, { width: 0, height: 0 });

    const visible = document.createElement('div');
    mockRect(visible, { width: 120, height: 32 });

    document.body.append(hiddenDisplay, hiddenVis, zeroRect, visible);

    expect(isVisibleElement(hiddenDisplay)).toBe(false);
    expect(isVisibleElement(hiddenVis)).toBe(false);
    expect(isVisibleElement(zeroRect)).toBe(false);
    expect(isVisibleElement(visible)).toBe(true);
  });

  it('extractReactSource reads __reactFiber$ component name and _debugSource', () => {
    const btn = document.createElement('button');
    function PricingDrawer() {}
    PricingDrawer.displayName = 'PricingDrawer';

    (btn as unknown as Record<string, unknown>).__reactFiber$test123 = {
      type: 'button',
      return: {
        type: PricingDrawer,
        _debugSource: {
          fileName: 'src/components/PricingDrawer.tsx',
          lineNumber: 42,
          columnNumber: 7,
        },
        return: null,
      },
    };

    const source = extractReactSource(btn);
    expect(source).toEqual({
      componentName: 'PricingDrawer',
      fileName: 'src/components/PricingDrawer.tsx',
      lineNumber: 42,
      columnNumber: 7,
    });
  });

  it('observeLayoutShifts tracks non-input shifts with dx/dy vectors and skips hadRecentInput', () => {
    const holder: { cb: ((list: { getEntries: () => unknown[] }) => void) | null } = {
      cb: null,
    };
    const disconnectMock = vi.fn();

    class MockPerformanceObserver {
      static supportedEntryTypes = ['layout-shift'];
      constructor(cb: (list: { getEntries: () => unknown[] }) => void) {
        holder.cb = cb;
      }
      observe() {}
      disconnect() {
        disconnectMock();
      }
    }

    vi.stubGlobal('PerformanceObserver', MockPerformanceObserver);

    const hero = document.createElement('div');
    hero.id = 'hero-cta';
    const ignored = document.createElement('div');
    ignored.setAttribute('data-layout-scan-ignore', 'true');
    document.body.append(hero, ignored);

    const received: unknown[] = [];
    const stop = observeLayoutShifts((shift) => received.push(shift));

    holder.cb?.({
      getEntries: () => [
        {
          value: 0.18,
          hadRecentInput: true,
          startTime: 100,
          sources: [{ node: hero }],
        },
        {
          value: 0.15,
          hadRecentInput: false,
          startTime: 220,
          sources: [{ node: ignored }],
        },
        {
          value: 0.24,
          hadRecentInput: false,
          startTime: 350,
          sources: [
            {
              node: hero,
              previousRect: { x: 10, y: 80, width: 200, height: 40 },
              currentRect: { x: 10, y: 145, width: 200, height: 40 },
            },
          ],
        },
      ],
    });

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      type: 'cls',
      value: 0.24,
      hadRecentInput: false,
      sources: [
        {
          selector: '#hero-cta',
          dx: 0,
          dy: 65,
        },
      ],
    });

    stop();
    expect(disconnectMock).toHaveBeenCalledTimes(1);
  });

  it('formatForAgent produces concise structured diagnostics for all issue categories', () => {
    const emptyReport: LayoutReport = {
      url: 'https://example.com',
      timestamp: 0,
      viewport: { width: 375, height: 812 },
      clsTotal: 0,
      cls: [],
      overflow: [],
      sticky: [],
      stacking: [],
      totalIssues: 0,
    };
    expect(formatForAgent(emptyReport)).toContain('No layout bugs detected.');

    const fullReport: LayoutReport = {
      url: 'https://app.test/pricing',
      timestamp: 1000,
      viewport: { width: 375, height: 812 },
      clsTotal: 0.21,
      cls: [
        {
          type: 'cls',
          value: 0.21,
          startTime: 410,
          hadRecentInput: false,
          sources: [
            {
              selector: '#cta-btn',
              previousRect: { x: 16, y: 100, width: 200, height: 44 },
              currentRect: { x: 16, y: 180, width: 200, height: 44 },
              dx: 0,
              dy: 80,
              reactSource: { componentName: 'HeroCta', fileName: 'Hero.tsx', lineNumber: 19 },
            },
          ],
          message: 'Shift',
          suggestedFix: 'Reserve image height.',
        },
      ],
      overflow: [
        {
          type: 'overflow',
          selector: '#table-wrap',
          overflowPx: 45,
          direction: 'right',
          rect: { left: 0, right: 420, width: 420 },
          viewportWidth: 375,
          message: 'Overflows',
          suggestedFix: 'Add overflow-x: auto on #table-wrap.',
        },
      ],
      sticky: [
        {
          type: 'sticky',
          selector: '#nav',
          reason: 'ancestor-overflow',
          blockingSelector: '#page-shell',
          overflowProperty: 'overflow',
          overflowValue: 'hidden',
          message: 'Blocked',
          suggestedFix: 'Use overflow: clip.',
        },
      ],
      stacking: [
        {
          type: 'stacking',
          selector: '#popover',
          zIndex: 9999,
          trappedBySelector: '#animated-card',
          trappedByReason: 'transform creates a stacking context',
          trappedByProperty: 'transform',
          trappedByValue: 'translateZ(0)',
          trappedByZIndex: 'auto',
          stackingChain: [],
          reactSource: { componentName: 'Popover', fileName: 'Popover.tsx', lineNumber: 88 },
          message: 'Trapped',
          suggestedFix: 'Portal #popover to document.body.',
        },
      ],
      totalIssues: 4,
    };

    const output = formatForAgent(fullReport);
    expect(output).toContain('## CLS');
    expect(output).toContain('## OVERFLOW');
    expect(output).toContain('## BROKEN STICKY');
    expect(output).toContain('## TRAPPED Z-INDEX');
    expect(output).toContain('<Popover> (Popover.tsx:88)');
    expect(output).toContain('Portal #popover to document.body.');
  });

  it('mounts Shadow DOM HUD with data-layout-scan-ignore, inspects z-index on click, and unmounts cleanly', () => {
    const trap = document.createElement('div');
    trap.id = 'hud-trap';
    trap.style.transform = 'scale(1)';
    const target = document.createElement('div');
    target.id = 'hud-target';
    target.style.position = 'absolute';
    target.style.zIndex = '999';
    trap.appendChild(target);
    document.body.appendChild(trap);

    mockRect(trap, { width: 200, height: 200 });
    mockRect(target, { width: 100, height: 40 });

    const stop = startLayoutScan({ trackCls: false });
    const hudHost = document.getElementById('layout-scan-hud-root');
    expect(hudHost).not.toBeNull();
    expect(hudHost?.getAttribute('data-layout-scan-ignore')).toBe('true');
    expect(isIgnoredElement(hudHost)).toBe(true);
    expect(hudHost?.shadowRoot).not.toBeNull();

    const buttons = Array.from(hudHost?.shadowRoot?.querySelectorAll('button') ?? []);
    const inspectBtn = buttons.find((b) => b.textContent === 'Z-Index Inspect');
    expect(inspectBtn).toBeDefined();

    inspectBtn?.click();
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    const inspectCard = hudHost?.shadowRoot?.querySelector('.ls-inspect-card') as HTMLElement | null;
    expect(inspectCard?.hidden).toBe(false);
    expect(inspectCard?.textContent).toContain('#hud-trap');

    stop();
    expect(document.getElementById('layout-scan-hud-root')).toBeNull();
  });

  it('HUD Copy for Agent writes formatted diagnostics to clipboard and Rescan updates badges', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const stop = startLayoutScan({ trackCls: false });
    const hudHost = document.getElementById('layout-scan-hud-root');
    const buttons = Array.from(hudHost?.shadowRoot?.querySelectorAll('button') ?? []);
    const copyBtn = buttons.find((b) => b.textContent === 'Copy for Agent');
    const rescanBtn = buttons.find((b) => b.textContent === 'Rescan');

    const overflowEl = document.createElement('div');
    overflowEl.id = 'late-overflow';
    document.body.appendChild(overflowEl);
    mockRect(overflowEl, { left: 0, right: 450, width: 450, height: 30 });

    rescanBtn?.click();
    copyBtn?.click();
    await Promise.resolve();

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toContain('#late-overflow');
    stop();
  });

  it('diagnoseStackingContext warns when transform captures position: fixed', () => {
    const transformedParent = document.createElement('div');
    transformedParent.id = 'transform-shell';
    transformedParent.style.transform = 'translateX(10px)';

    const fixedModal = document.createElement('div');
    fixedModal.id = 'captured-fixed';
    fixedModal.style.position = 'fixed';
    fixedModal.style.zIndex = '100';

    transformedParent.appendChild(fixedModal);
    document.body.appendChild(transformedParent);
    mockRect(transformedParent, { width: 300, height: 300 });
    mockRect(fixedModal, { width: 200, height: 200 });

    const diag = diagnoseStackingContext(fixedModal);
    expect(diag.trappedBy?.selector).toBe('#transform-shell');
    expect(diag.suggestedFix).toContain('captures fixed positioning');
  });

  it('findTrappedZIndexElements detects isolation, contain, and will-change traps in DOM', () => {
    const isoWrap = document.createElement('div');
    isoWrap.id = 'iso-wrap';
    isoWrap.style.isolation = 'isolate';
    const childA = document.createElement('div');
    childA.id = 'child-a';
    childA.style.position = 'relative';
    childA.style.zIndex = '20';
    isoWrap.appendChild(childA);

    const containWrap = document.createElement('div');
    containWrap.id = 'contain-wrap';
    containWrap.style.contain = 'layout';
    const childB = document.createElement('div');
    childB.id = 'child-b';
    childB.style.position = 'absolute';
    childB.style.zIndex = '30';
    containWrap.appendChild(childB);

    const wcWrap = document.createElement('div');
    wcWrap.id = 'wc-wrap';
    wcWrap.style.willChange = 'transform';
    const childC = document.createElement('div');
    childC.id = 'child-c';
    childC.style.position = 'relative';
    childC.style.zIndex = '40';
    wcWrap.appendChild(childC);

    document.body.append(isoWrap, containWrap, wcWrap);
    for (const el of [isoWrap, childA, containWrap, childB, wcWrap, childC]) {
      mockRect(el, { width: 100, height: 50 });
    }

    const issues = findTrappedZIndexElements(document);
    expect(issues.map((i) => i.trappedByProperty).sort()).toEqual([
      'contain',
      'isolation',
      'will-change',
    ]);
  });

  it('findBrokenSticky reports overflow: auto / scroll ancestors scoping sticky', () => {
    const scrollBox = document.createElement('div');
    scrollBox.id = 'scroll-box';
    scrollBox.style.overflowY = 'auto';

    const stickyNav = document.createElement('nav');
    stickyNav.id = 'sticky-nav';
    stickyNav.style.position = 'sticky';
    stickyNav.style.top = '0px';

    scrollBox.appendChild(stickyNav);
    document.body.appendChild(scrollBox);
    mockRect(scrollBox, { width: 375, height: 600 });
    mockRect(stickyNav, { width: 375, height: 48 });

    const issues = findBrokenSticky(document);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.overflowValue).toBe('auto');
    expect(issues[0]?.message).toContain('scoped to ancestor #scroll-box');
  });

  it('findOverflowElements detects left-edge and both-edge horizontal overflow', () => {
    const leftOffender = document.createElement('div');
    leftOffender.id = 'left-offender';
    mockRect(leftOffender, { left: -40, right: 100, width: 140, height: 20 });

    const bothOffender = document.createElement('div');
    bothOffender.id = 'both-offender';
    mockRect(bothOffender, { left: -15, right: 410, width: 425, height: 20 });

    document.body.append(leftOffender, bothOffender);

    const issues = findOverflowElements(document, 1);
    const left = issues.find((i) => i.selector === '#left-offender');
    const both = issues.find((i) => i.selector === '#both-offender');

    expect(left?.direction).toBe('left');
    expect(left?.overflowPx).toBe(40);
    expect(both?.direction).toBe('both');
    expect(both?.overflowPx).toBe(35);
  });

  it('auditPageLayout collects buffered CLS entries and expectNoLayoutBugs fails when clsTotal exceeds maxCls', async () => {
    const shiftedEl = document.createElement('div');
    shiftedEl.id = 'cls-banner';
    document.body.appendChild(shiftedEl);
    mockRect(shiftedEl, { width: 300, height: 60 });

    vi.spyOn(performance, 'getEntriesByType').mockImplementation((type: string) => {
      if (type !== 'layout-shift') return [];
      return [
        {
          name: 'layout-shift',
          entryType: 'layout-shift',
          startTime: 180,
          duration: 0,
          value: 0.18,
          hadRecentInput: false,
          sources: [
            {
              node: shiftedEl,
              previousRect: { x: 0, y: 20, width: 300, height: 60 },
              currentRect: { x: 0, y: 120, width: 300, height: 60 },
            },
          ],
          toJSON: () => ({}),
        } as unknown as PerformanceEntry,
      ];
    });

    const mockPage: PageLike = {
      evaluate: async (fn, arg) => fn(arg as never),
    };

    const report = await auditPageLayout(mockPage);
    expect(report.clsTotal).toBe(0.18);
    expect(report.cls).toHaveLength(1);
    expect(report.cls[0]?.sources[0]?.dy).toBe(100);

    await expect(expectNoLayoutBugs(mockPage, { maxCls: 0.1 })).rejects.toThrow(
      /## CLS[\s\S]*#cls-banner/,
    );
  });

  it('auditPageLayout and expectNoLayoutBugs pass on clean pages and throw agent-formatted Error on bugs', async () => {
    const mockPage: PageLike = {
      url: () => 'https://ci.test/checkout',
      evaluate: async (fn, arg) => fn(arg as never),
    };

    const cleanEl = document.createElement('div');
    cleanEl.id = 'clean-box';
    document.body.appendChild(cleanEl);
    mockRect(cleanEl, { left: 0, right: 300, width: 300, height: 100 });

    const cleanReport = await expectNoLayoutBugs(mockPage);
    expect(cleanReport.totalIssues).toBe(0);
    expect(cleanReport.url).toBe(window.location.href);

    const overflowEl = document.createElement('div');
    overflowEl.id = 'ci-overflow-bug';
    document.body.appendChild(overflowEl);
    mockRect(overflowEl, { left: 0, right: 520, width: 520, height: 50 });

    const audited = await auditPageLayout(mockPage);
    expect(audited.overflow).toHaveLength(1);

    await expect(expectNoLayoutBugs(mockPage)).rejects.toThrow(/## OVERFLOW[\s\S]*#ci-overflow-bug/);
  });

  it('expectNoLayoutBugs respects failOn and maxCls overrides', async () => {
    const mockPage: PageLike = {
      evaluate: async (fn, arg) => fn(arg as never),
    };

    const overflowEl = document.createElement('div');
    overflowEl.id = 'ignored-overflow';
    document.body.appendChild(overflowEl);
    mockRect(overflowEl, { left: 0, right: 500, width: 500, height: 50 });

    const report = await expectNoLayoutBugs(mockPage, {
      failOn: { overflow: false, sticky: true, stacking: true, cls: true },
    });
    expect(report.overflow).toHaveLength(1);
  });

  it('CLI prints help, --ci, --snippet, --agent-prompt, --version, and rejects unknown flags', () => {
    const help = runCli(['--help']);
    expect(help.exitCode).toBe(0);
    expect(help.output).toContain('layout-scan v0.1.0');
    expect(help.output).toContain('--ci');

    const ci = runCli(['--ci']);
    expect(ci.exitCode).toBe(0);
    expect(ci.output).toContain('expectNoLayoutBugs');

    const snippet = runCli(['--snippet']);
    expect(snippet.exitCode).toBe(0);
    expect(snippet.output).toContain('startLayoutScan');

    const prompt = runCli(['--agent-prompt']);
    expect(prompt.exitCode).toBe(0);
    expect(prompt.output).toContain('NEVER guess fixes');

    const version = runCli(['--version']);
    expect(version.exitCode).toBe(0);
    expect(version.output.trim()).toBe('layout-scan v0.1.0');

    const bad = runCli(['--nope']);
    expect(bad.exitCode).toBe(1);
    expect(bad.output).toContain('Unknown option: --nope');
  });

  it('is 100% SSR-safe when window and document are undefined', () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('document', undefined);

    expect(isBrowser()).toBe(false);
    const report = scanLayout();
    expect(report.url).toBe('ssr');
    expect(report.totalIssues).toBe(0);

    const stop = startLayoutScan();
    expect(() => stop()).not.toThrow();
    expect(findBrokenSticky()).toEqual([]);
    expect(findOverflowElements()).toEqual([]);
    expect(findTrappedZIndexElements()).toEqual([]);
    expect(() => observeLayoutShifts(() => {})()).not.toThrow();
  });
});
