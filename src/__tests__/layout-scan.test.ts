import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeClsScore,
  diagnoseStackingContext,
  diffLayoutReports,
  extractReactSource,
  findBrokenSticky,
  findOverflowElements,
  findTrappedZIndexElements,
  formatDiffForAgent,
  formatForAgent,
  formatGitHubPrComment,
  formatSarif,
  getSelectorPath,
  getStackingContextReason,
  isBrowser,
  isIgnoredElement,
  isVisibleElement,
  observeLayoutShifts,
  scanLayout,
  startLayoutScan,
  stopLayoutScan,
  type LayoutReportDiff,
  type SarifLog,
} from '../index';
import {
  auditPageLayout,
  captureAnnotatedScreenshot,
  expectNoLayoutBugs,
  formatGitHubPrComment as formatGitHubPrCommentFromPlaywright,
} from '../playwright';
import { getBrowserAuditExpression } from '../core/page-audit';
import {
  buildBookmarklet,
  handleMcpMessage,
  isDirectCliExecution,
  runCli,
  runCliAsync,
  startMcpStdioServer,
} from '../cli';
import { copyText } from '../overlay/hud';
import type { LayoutReport, PageLike } from '../types';

const PKG_VERSION = (
  JSON.parse(readFileSync(`${process.cwd()}/package.json`, 'utf8')) as { version: string }
).version;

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
  const width = rect.width ?? (rect.right ?? 100) - (rect.left ?? 0);
  const height = rect.height ?? (rect.bottom ?? 40) - (rect.top ?? 0);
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

function mockScrollMetrics(
  el: Element,
  metrics: Partial<{
    clientWidth: number;
    clientHeight: number;
    scrollWidth: number;
    scrollHeight: number;
  }>,
): void {
  for (const [key, val] of Object.entries(metrics)) {
    Object.defineProperty(el, key, {
      configurable: true,
      value: val,
    });
  }
}

describe('layout-scan', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('style');
    Object.defineProperty(document.documentElement, 'clientWidth', {
      configurable: true,
      value: 375,
    });
    Object.defineProperty(document.documentElement, 'clientHeight', {
      configurable: true,
      value: 812,
    });
    Object.defineProperty(window, 'scrollX', {
      configurable: true,
      value: 0,
    });
    Object.defineProperty(window, 'pageXOffset', {
      configurable: true,
      value: 0,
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

  it('respects default minZIndexThreshold=50 and always reports position: fixed captured by transform/filter/etc.', () => {
    const transformBox = document.createElement('div');
    transformBox.id = 'transform-box';
    transformBox.style.transform = 'translateZ(0)';

    const lowRelative = document.createElement('div');
    lowRelative.id = 'low-relative';
    lowRelative.style.position = 'relative';
    lowRelative.style.zIndex = '30';

    const fixedNoZ = document.createElement('div');
    fixedNoZ.id = 'captured-fixed-auto';
    fixedNoZ.style.position = 'fixed';

    transformBox.append(lowRelative, fixedNoZ);
    document.body.appendChild(transformBox);
    mockRect(transformBox, { width: 300, height: 300 });
    mockRect(lowRelative, { width: 100, height: 40 });
    mockRect(fixedNoZ, { width: 200, height: 80 });

    const defaultIssues = findTrappedZIndexElements(document);
    expect(defaultIssues).toHaveLength(1);
    expect(defaultIssues[0]?.selector).toBe('#captured-fixed-auto');
    expect(defaultIssues[0]?.severity).toBe('high');
    expect(defaultIssues[0]?.trappedByProperty).toBe('transform');

    const loweredThresholdIssues = findTrappedZIndexElements(document, 50, 20);
    expect(loweredThresholdIssues.map((i) => i.selector).sort()).toEqual([
      '#captured-fixed-auto',
      '#low-relative',
    ]);
  });

  it('exempts native Top Layer (:modal / :popover-open) and root wrapper isolation: isolate', () => {
    const nextWrapper = document.createElement('div');
    nextWrapper.id = '__next';
    nextWrapper.style.isolation = 'isolate';

    const modalInsideNext = document.createElement('div');
    modalInsideNext.id = 'next-modal';
    modalInsideNext.style.position = 'fixed';
    modalInsideNext.style.zIndex = '999';
    nextWrapper.appendChild(modalInsideNext);

    const radixPortal = document.createElement('div');
    radixPortal.setAttribute('data-radix-portal', '');
    radixPortal.style.isolation = 'isolate';
    const radixDialog = document.createElement('div');
    radixDialog.id = 'radix-dialog';
    radixDialog.style.position = 'absolute';
    radixDialog.style.zIndex = '200';
    radixPortal.appendChild(radixDialog);

    const transformCard = document.createElement('div');
    transformCard.id = 'top-layer-host';
    transformCard.style.transform = 'scale(1)';
    const nativeDialog = document.createElement('dialog');
    nativeDialog.id = 'native-modal';
    nativeDialog.style.position = 'fixed';
    nativeDialog.style.zIndex = '999';
    const nativeMatches = nativeDialog.matches.bind(nativeDialog);
    Object.defineProperty(nativeDialog, 'matches', {
      configurable: true,
      value: (selector: string) =>
        selector === ':modal' ? true : nativeMatches(selector),
    });
    transformCard.appendChild(nativeDialog);

    document.body.append(nextWrapper, radixPortal, transformCard);
    for (const el of [
      nextWrapper,
      modalInsideNext,
      radixPortal,
      radixDialog,
      transformCard,
      nativeDialog,
    ]) {
      mockRect(el, { width: 200, height: 100 });
    }

    expect(findTrappedZIndexElements(document)).toEqual([]);
    expect(diagnoseStackingContext(nativeDialog).trappedBy).toBeNull();
    expect(diagnoseStackingContext(modalInsideNext).trappedBy).toBeNull();

    // If #__next ALSO has transform, it MUST still trap!
    nextWrapper.style.transform = 'translateY(1px)';
    const issues = findTrappedZIndexElements(document);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.selector).toBe('#next-modal');
    expect(issues[0]?.trappedByProperty).toBe('transform');
  });

  it('findBrokenSticky detects overflow: hidden and missing inset while NOT flagging overflow: clip', () => {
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

    const stickyInClip = document.createElement('aside');
    stickyInClip.id = 'sticky-in-clip';
    stickyInClip.style.position = 'sticky';
    stickyInClip.style.top = '0px';
    clipWrapper.appendChild(stickyInClip);

    const stickyNoInset = document.createElement('aside');
    stickyNoInset.id = 'sticky-no-inset';
    stickyNoInset.style.position = 'sticky';
    clipWrapper.appendChild(stickyNoInset);

    document.body.append(hiddenWrapper, clipWrapper);
    mockRect(hiddenWrapper, { width: 375, height: 1000 });
    mockRect(stickyWithHidden, { width: 375, height: 60 });
    mockRect(clipWrapper, { width: 375, height: 1000 });
    mockRect(stickyInClip, { width: 375, height: 60 });
    mockRect(stickyNoInset, { width: 375, height: 60 });

    const issues = findBrokenSticky(document);
    const hiddenIssue = issues.find(
      (i) => i.selector === '#sticky-header' && i.reason === 'ancestor-overflow',
    );
    const clipFalsePositive = issues.find((i) => i.selector === '#sticky-in-clip');
    const missingInsetIssue = issues.find(
      (i) => i.selector === '#sticky-no-inset' && i.reason === 'missing-inset',
    );
    const clipAncestorIssue = issues.find(
      (i) => i.selector === '#sticky-no-inset' && i.reason === 'ancestor-overflow',
    );

    expect(hiddenIssue?.blockingSelector).toBe('#hidden-wrap');
    expect(hiddenIssue?.overflowValue).toBe('hidden');
    expect(hiddenIssue?.suggestedFix).toContain('clip');
    expect(clipFalsePositive).toBeUndefined();
    expect(missingInsetIssue).toBeDefined();
    expect(clipAncestorIssue).toBeUndefined();
  });

  it('findBrokenSticky avoids false positives on actively scrollable containers and checks horizontal sticky axis', () => {
    // 1. Intentional vertical scroll container (scrollHeight > clientHeight)
    const verticalScroll = document.createElement('div');
    verticalScroll.id = 'real-scroll-box';
    verticalScroll.style.overflowY = 'auto';
    const stickyInScroll = document.createElement('div');
    stickyInScroll.id = 'working-sticky';
    stickyInScroll.style.position = 'sticky';
    stickyInScroll.style.top = '0px';
    verticalScroll.appendChild(stickyInScroll);

    mockRect(verticalScroll, { width: 375, height: 400 });
    mockScrollMetrics(verticalScroll, { clientHeight: 400, scrollHeight: 1200 });
    mockRect(stickyInScroll, { width: 375, height: 48 });

    // 2. Horizontal-only sticky inside equal-height wide parent (must NOT trigger height no-scroll-room!)
    const wideTrack = document.createElement('div');
    wideTrack.id = 'wide-track';
    const horizSticky = document.createElement('div');
    horizSticky.id = 'horiz-sticky';
    horizSticky.style.position = 'sticky';
    horizSticky.style.left = '0px';
    wideTrack.appendChild(horizSticky);

    mockRect(wideTrack, { width: 900, height: 64 });
    mockRect(horizSticky, { width: 120, height: 64 });

    // 3. Horizontal-only sticky with matching width DOES trigger no-scroll-room
    const tightTrack = document.createElement('div');
    tightTrack.id = 'tight-track';
    const stuckHoriz = document.createElement('div');
    stuckHoriz.id = 'stuck-horiz';
    stuckHoriz.style.position = 'sticky';
    stuckHoriz.style.left = '0px';
    tightTrack.appendChild(stuckHoriz);

    mockRect(tightTrack, { width: 120, height: 200 });
    mockRect(stuckHoriz, { width: 120, height: 64 });

    document.body.append(verticalScroll, wideTrack, tightTrack);

    const issues = findBrokenSticky(document);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.selector).toBe('#stuck-horiz');
    expect(issues[0]?.reason).toBe('no-scroll-room');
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

  it('findOverflowElements handles window.scrollX, <html> overflow-x clip/hidden, and descendant deduplication', () => {
    // 1. Scrolled viewport: normal box at doc 0..375 has rect.left=-120, rect.right=255 -> NOT left overflow!
    Object.defineProperty(window, 'scrollX', { configurable: true, value: 120 });

    const normalBox = document.createElement('div');
    normalBox.id = 'normal-scrolled';
    mockRect(normalBox, { left: -120, right: 255, width: 375, height: 40 });

    // Table overflowing to docRight = 600 (rect.right = 480 when scrollX = 120) with 5 child cells
    const table = document.createElement('table');
    table.id = 'wide-table';
    mockRect(table, { left: -120, right: 480, width: 600, height: 80 });
    const row = document.createElement('tr');
    mockRect(row, { left: -120, right: 480, width: 600, height: 80 });
    for (let i = 0; i < 5; i++) {
      const td = document.createElement('td');
      mockRect(td, { left: -120 + i * 120, right: i * 120, width: 120, height: 40 });
      row.appendChild(td);
    }
    table.appendChild(row);

    document.body.append(normalBox, table);

    const scrolledIssues = findOverflowElements(document, 1);
    expect(scrolledIssues).toHaveLength(1);
    expect(scrolledIssues[0]?.selector).toBe('#wide-table');
    expect(scrolledIssues[0]?.direction).toBe('right');
    expect(scrolledIssues[0]?.overflowPx).toBe(225);

    // 2. <html> with overflow-x: clip suppresses viewport overflow
    document.documentElement.style.overflowX = 'clip';
    expect(findOverflowElements(document, 1)).toEqual([]);

    // 3. <html> with overflow-x: auto does NOT suppress overflow
    document.documentElement.style.overflowX = 'auto';
    expect(findOverflowElements(document, 1)).toHaveLength(1);
  });

  it('escapes Tailwind utility classes via CSS.escape in selectors', () => {
    const el = document.createElement('div');
    el.className = 'md:w-1/2 z-[999]';
    document.body.appendChild(el);
    const selector = getSelectorPath(el);
    expect(selector).toContain('md\\:w-1\\/2');
    expect(selector).toContain('z-\\[999\\]');
  });

  it('disambiguates sibling elements sharing the same tag and first two class names using :nth-of-type(N)', () => {
    const grid = document.createElement('div');
    grid.className = 'grid';

    const hero = document.createElement('section');
    hero.className = 'hero';
    grid.appendChild(hero);

    const cards: HTMLElement[] = [];
    for (let i = 0; i < 4; i++) {
      const card = document.createElement('section');
      card.className = 'arena extra-card';
      const inner = document.createElement('div');
      inner.className = 'stage';
      card.appendChild(inner);
      grid.appendChild(card);
      cards.push(card);
    }

    document.body.appendChild(grid);

    // Unique class segment (`section.hero`) stays concise without :nth-of-type
    expect(getSelectorPath(hero)).toBe('body > div.grid > section.hero');

    // Sibling `section.arena.extra-card` cards get distinct :nth-of-type(N) matching CSS :nth-of-type semantics
    const selectors = cards.map((card) => getSelectorPath(card));
    expect(selectors).toEqual([
      'body > div.grid > section.arena.extra-card:nth-of-type(2)',
      'body > div.grid > section.arena.extra-card:nth-of-type(3)',
      'body > div.grid > section.arena.extra-card:nth-of-type(4)',
      'body > div.grid > section.arena.extra-card:nth-of-type(5)',
    ]);
    expect(new Set(selectors).size).toBe(4);
    for (let i = 0; i < cards.length; i++) {
      expect(document.querySelector(selectors[i]!)).toBe(cards[i]);
    }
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

  it('extractReactSource reads __reactFiber$ component name and _debugSource (React 18 fallback)', () => {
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

  it('extractReactSource parses React 19 _debugStack before _debugSource (V8 & Safari frames)', () => {
    const card = document.createElement('div');
    function CheckoutModal() {}

    const react19Stack = [
      'Error: react-stack-top-frame',
      '    at jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=123:88:12)',
      '    at CheckoutModal (http://localhost:5173/src/components/CheckoutModal.tsx?t=999:73:11)',
      '    at App (http://localhost:5173/src/App.tsx:12:5)',
    ].join('\n');

    (card as unknown as Record<string, unknown>).__reactFiber$r19 = {
      type: 'div',
      _debugStack: { stack: react19Stack },
      return: {
        type: CheckoutModal,
        _debugSource: {
          fileName: 'legacy/OldPath.tsx',
          lineNumber: 1,
        },
        return: null,
      },
    };

    expect(extractReactSource(card)).toEqual({
      componentName: 'CheckoutModal',
      fileName: 'http://localhost:5173/src/components/CheckoutModal.tsx',
      lineNumber: 73,
      columnNumber: 11,
    });

    // Safari / Firefox stack format
    const safariEl = document.createElement('span');
    (safariEl as unknown as Record<string, unknown>).__reactFiber$saf = {
      type: 'span',
      _debugStack: {
        stack: [
          'jsxDEV@http://localhost:3000/node_modules/react/jsx-dev-runtime.js:12:3',
          'PriceTag@http://localhost:3000/src/PriceTag.tsx:29:9',
        ].join('\n'),
      },
      return: null,
    };
    expect(extractReactSource(safariEl)).toEqual({
      componentName: 'PriceTag',
      fileName: 'http://localhost:3000/src/PriceTag.tsx',
      lineNumber: 29,
      columnNumber: 9,
    });
  });

  it('computeClsScore implements Core Web Vitals max session window (1s gap / 5s max window)', () => {
    // 1s gap splits sessions: [100ms: 0.08, 600ms: 0.07] = 0.15 vs [2000ms: 0.06] = 0.06
    expect(
      computeClsScore([
        { startTime: 100, value: 0.08 },
        { startTime: 600, value: 0.07 },
        { startTime: 2000, value: 0.06 },
      ]),
    ).toBe(0.15);

    // 5s max window cap: 7 entries from 0..4800ms = 0.35, then 5600ms starts a new window
    const steadyBurst = [0, 800, 1600, 2400, 3200, 4000, 4800, 5600].map(
      (startTime) => ({ startTime, value: 0.05 }),
    );
    expect(computeClsScore(steadyBurst)).toBe(0.35);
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

  it('scanLayout reuses per-scan WeakMap caches and startLayoutScan rAF-throttles CLS updates', async () => {
    const getStyleSpy = vi.spyOn(window, 'getComputedStyle');

    const box = document.createElement('div');
    box.id = 'cached-box';
    box.style.position = 'sticky';
    box.style.top = '0px';
    document.body.appendChild(box);
    mockRect(box, { width: 200, height: 40 });

    scanLayout();
    const callsFirstScan = getStyleSpy.mock.calls.filter(([target]) => target === box).length;
    expect(callsFirstScan).toBe(1);

    // Test rAF batching of CLS shifts
    const holder: { cb: ((list: { getEntries: () => unknown[] }) => void) | null } = {
      cb: null,
    };
    class MockPO {
      static supportedEntryTypes = ['layout-shift'];
      constructor(cb: (list: { getEntries: () => unknown[] }) => void) {
        holder.cb = cb;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('PerformanceObserver', MockPO);

    const onReport = vi.fn();
    const onClsShift = vi.fn();
    const stop = startLayoutScan({ overlay: false, onReport, onClsShift });
    expect(onReport).toHaveBeenCalledTimes(1);

    holder.cb?.({
      getEntries: () => [
        { value: 0.05, hadRecentInput: false, startTime: 100, sources: [] },
        { value: 0.08, hadRecentInput: false, startTime: 250, sources: [] },
      ],
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(onReport).toHaveBeenCalledTimes(2);
    expect(onClsShift).toHaveBeenCalledTimes(2);
    expect(onReport.mock.calls[1]?.[0]?.clsTotal).toBe(0.13);
    stop();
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
          severity: 'high',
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
    expect(output).toContain('[HIGH]');
    expect(output).toContain('<Popover> (Popover.tsx:88)');
    expect(output).toContain('Portal #popover to document.body.');
  });

  it('mounts Shadow DOM HUD with data-layout-scan-ignore, hover preview, Escape cancel, dual-highlight SVG connector, and unmounts cleanly', () => {
    const trap = document.createElement('div');
    trap.id = 'hud-trap';
    trap.style.transform = 'scale(1)';
    const target = document.createElement('div');
    target.id = 'hud-target';
    target.style.position = 'absolute';
    target.style.zIndex = '999';
    trap.appendChild(target);
    document.body.appendChild(trap);

    mockRect(trap, { left: 0, top: 0, width: 200, height: 200 });
    mockRect(target, { left: 20, top: 20, width: 100, height: 40 });

    const stop = startLayoutScan({ trackCls: false });
    const hudHost = document.getElementById('layout-scan-hud-root');
    expect(hudHost).not.toBeNull();
    expect(hudHost?.getAttribute('data-layout-scan-ignore')).toBe('true');
    expect(isIgnoredElement(hudHost)).toBe(true);
    expect(hudHost?.shadowRoot).not.toBeNull();

    const buttons = Array.from(hudHost?.shadowRoot?.querySelectorAll('button') ?? []);
    const inspectBtn = buttons.find((b) => b.textContent === 'Z-Index Inspect');
    expect(inspectBtn).toBeDefined();

    // Activate inspect, trigger hover preview, then cancel with Escape
    inspectBtn?.click();
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    expect(hudHost?.shadowRoot?.querySelector('.ls-hover-box')).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(hudHost?.shadowRoot?.querySelector('.ls-hover-box')).toBeNull();
    expect(inspectBtn?.textContent).toBe('Z-Index Inspect');

    // Re-enter inspect and click target to render dual-highlight + SVG connector
    inspectBtn?.click();
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    const inspectCard = hudHost?.shadowRoot?.querySelector('.ls-inspect-card') as HTMLElement | null;
    expect(inspectCard?.hidden).toBe(false);
    expect(inspectCard?.textContent).toContain('#hud-trap');
    expect(hudHost?.shadowRoot?.querySelector('.ls-box-inspect-target')).not.toBeNull();
    expect(hudHost?.shadowRoot?.querySelector('.ls-box-inspect-trap')).not.toBeNull();
    expect(hudHost?.shadowRoot?.querySelector('marker#ls-trap-arrow')).not.toBeNull();

    stop();
    expect(document.getElementById('layout-scan-hud-root')).toBeNull();
  });

  it('HUD targets exact WeakRef element across duplicate classes, updates on passive scroll, and toggles pill via Alt+Shift+L', async () => {
    const firstCard = document.createElement('div');
    firstCard.className = 'card';
    mockRect(firstCard, { left: 0, top: 10, width: 200, height: 50 });

    const secondCard = document.createElement('div');
    secondCard.className = 'card';
    mockRect(secondCard, { left: 0, top: 90, width: 520, height: 50 });

    document.body.append(firstCard, secondCard);

    const stop = startLayoutScan({ trackCls: false });
    const hudHost = document.getElementById('layout-scan-hud-root');
    const ovBox = hudHost?.shadowRoot?.querySelector('.ls-box-overflow') as HTMLElement | null;
    expect(ovBox?.style.top).toBe('90px');
    expect(ovBox?.style.width).toBe('520px');

    // Simulate scroll changing secondCard's top rect
    mockRect(secondCard, { left: 0, top: 30, width: 520, height: 50 });
    window.dispatchEvent(new Event('scroll'));
    await new Promise((resolve) => setTimeout(resolve, 40));

    const updatedBox = hudHost?.shadowRoot?.querySelector('.ls-box-overflow') as HTMLElement | null;
    expect(updatedBox?.style.top).toBe('30px');

    // Toggle minimize-to-pill via Alt+Shift+L
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'L',
        code: 'KeyL',
        altKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    const panel = hudHost?.shadowRoot?.querySelector('.ls-panel');
    expect(panel?.classList.contains('ls-panel-pill')).toBe(true);

    // Expand back via Alt+Shift+L
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'L',
        code: 'KeyL',
        altKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(panel?.classList.contains('ls-panel-pill')).toBe(false);

    stop();
  });

  it('HUD renders CLS SVG arrowhead marker, dashed ghost rect, and displacement badge', async () => {
    const holder: { cb: ((list: { getEntries: () => unknown[] }) => void) | null } = {
      cb: null,
    };
    class MockPO {
      static supportedEntryTypes = ['layout-shift'];
      constructor(cb: (list: { getEntries: () => unknown[] }) => void) {
        holder.cb = cb;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('PerformanceObserver', MockPO);

    const cta = document.createElement('div');
    cta.id = 'cls-cta';
    document.body.appendChild(cta);
    mockRect(cta, { left: 20, top: 140, width: 200, height: 40 });

    const stop = startLayoutScan();
    holder.cb?.({
      getEntries: () => [
        {
          value: 0.125,
          hadRecentInput: false,
          startTime: 300,
          sources: [
            {
              node: cta,
              previousRect: { x: 20, y: 80, width: 200, height: 40 },
              currentRect: { x: 20, y: 140, width: 200, height: 40 },
            },
          ],
        },
      ],
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    const hudHost = document.getElementById('layout-scan-hud-root');
    expect(hudHost?.shadowRoot?.querySelector('marker#ls-cls-arrow')).not.toBeNull();
    expect(hudHost?.shadowRoot?.querySelector('svg rect[stroke-dasharray="4 3"]')).not.toBeNull();
    expect(hudHost?.shadowRoot?.querySelector('.ls-cls-badge')?.textContent).toContain('dy:+60px');

    stop();
  });

  it('HUD Copy for Agent writes formatted diagnostics to clipboard, supports execCommand fallback, and Rescan updates badges', async () => {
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

    // Test execCommand('copy') fallback when navigator.clipboard throws
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('No HTTPS')) },
    });
    const execSpy = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execSpy,
    });

    const fallbackOk = await copyText('agent-diagnostic-text');
    expect(fallbackOk).toBe(true);
    expect(execSpy).toHaveBeenCalledWith('copy');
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
    childA.style.zIndex = '60';
    isoWrap.appendChild(childA);

    const containWrap = document.createElement('div');
    containWrap.id = 'contain-wrap';
    containWrap.style.contain = 'layout';
    const childB = document.createElement('div');
    childB.id = 'child-b';
    childB.style.position = 'absolute';
    childB.style.zIndex = '70';
    containWrap.appendChild(childB);

    const wcWrap = document.createElement('div');
    wcWrap.id = 'wc-wrap';
    wcWrap.style.willChange = 'transform';
    const childC = document.createElement('div');
    childC.id = 'child-c';
    childC.style.position = 'relative';
    childC.style.zIndex = '80';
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

  it('findBrokenSticky reports overflow: auto / scroll ancestors scoping sticky when zero scroll room exists', () => {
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

  it('auditPageLayout collects CLS via real PerformanceObserver (even when performance.getEntriesByType returns [])', async () => {
    const shiftedEl = document.createElement('div');
    shiftedEl.id = 'po-banner';
    document.body.appendChild(shiftedEl);
    mockRect(shiftedEl, { width: 300, height: 60 });

    // Simulate real Chromium: getEntriesByType('layout-shift') ALWAYS returns []
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([]);

    const disconnectSpy = vi.fn();
    class RealLikePO {
      static supportedEntryTypes = ['layout-shift'];
      private readonly cb: (list: { getEntries: () => unknown[] }) => void;
      constructor(cb: (list: { getEntries: () => unknown[] }) => void) {
        this.cb = cb;
      }
      observe(opts: { type: string; buffered?: boolean }) {
        expect(opts.type).toBe('layout-shift');
        expect(opts.buffered).toBe(true);
        // Deliver two session-separated shifts: 0.08 + 0.07 (same window = 0.15), and 0.04 later (>1s gap)
        this.cb({
          getEntries: () => [
            {
              name: 'layout-shift',
              entryType: 'layout-shift',
              startTime: 100,
              duration: 0,
              value: 0.08,
              hadRecentInput: false,
              sources: [
                {
                  node: shiftedEl,
                  previousRect: { x: 0, y: 20, width: 300, height: 60 },
                  currentRect: { x: 0, y: 70, width: 300, height: 60 },
                },
              ],
            },
            {
              name: 'layout-shift',
              entryType: 'layout-shift',
              startTime: 500,
              duration: 0,
              value: 0.07,
              hadRecentInput: false,
              sources: [],
            },
            {
              name: 'layout-shift',
              entryType: 'layout-shift',
              startTime: 2200,
              duration: 0,
              value: 0.04,
              hadRecentInput: false,
              sources: [],
            },
          ],
        });
      }
      takeRecords() {
        return [];
      }
      disconnect() {
        disconnectSpy();
      }
    }

    vi.stubGlobal('PerformanceObserver', RealLikePO);

    const mockPage: PageLike = {
      evaluate: async (fn, arg) => fn(arg as never),
    };

    const report = await auditPageLayout(mockPage);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(report.cls).toHaveLength(3);
    expect(report.clsTotal).toBe(0.15);
    expect(report.cls[0]?.sources[0]?.dy).toBe(50);

    await expect(expectNoLayoutBugs(mockPage, { maxCls: 0.1 })).rejects.toThrow(
      /## CLS[\s\S]*#po-banner/,
    );
  });

  it('auditPageLayout falls back cleanly when PerformanceObserver is unavailable and expectNoLayoutBugs fails when clsTotal > maxCls', async () => {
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

    await expect(expectNoLayoutBugs(mockPage)).rejects.toThrow(
      /## OVERFLOW[\s\S]*#ci-overflow-bug/,
    );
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

  it('builds a self-contained browser CDP expression using CSS.escape', () => {
    const expr = getBrowserAuditExpression({
      overflowTolerance: 1,
      minZIndexThreshold: 50,
      maxDepth: 50,
      waitForClsMs: 0,
    });
    expect(expr).toContain('createLayoutEngine');
    expect(expr).toContain('CSS.escape');
    expect(expr).toContain('"minZIndexThreshold":50');
  });

  it('CLI prints help, --ci, --snippet, --agent-prompt, --bookmarklet, --version, and rejects unknown flags', () => {
    const help = runCli(['--help']);
    expect(help.exitCode).toBe(0);
    expect(help.output).toContain(`layout-scan v${PKG_VERSION}`);
    expect(help.output).toContain('check <url>');
    expect(help.output).toContain('--format <fmt>');
    expect(help.output).toContain('--pr-comment');
    expect(help.output).toContain('--screenshot');
    expect(help.output).toContain('mcp');

    const ci = runCli(['--ci']);
    expect(ci.exitCode).toBe(0);
    expect(ci.output).toContain('expectNoLayoutBugs');
    expect(ci.output).toContain('captureAnnotatedScreenshot');
    expect(ci.output).toContain('formatGitHubPrComment');

    const snippet = runCli(['--snippet']);
    expect(snippet.exitCode).toBe(0);
    expect(snippet.output).toContain('startLayoutScan');

    const prompt = runCli(['--agent-prompt']);
    expect(prompt.exitCode).toBe(0);
    expect(prompt.output).toContain('NEVER guess fixes');

    const bookmarklet = runCli(['--bookmarklet']);
    expect(bookmarklet.exitCode).toBe(0);
    expect(bookmarklet.output.trim().startsWith('javascript:')).toBe(true);
    expect(bookmarklet.output.trim()).not.toContain('\n');
    expect(buildBookmarklet()).toContain('startLayoutScan');

    const version = runCli(['--version']);
    expect(version.exitCode).toBe(0);
    expect(version.output.trim()).toBe(`layout-scan v${PKG_VERSION}`);

    const bad = runCli(['--nope']);
    expect(bad.exitCode).toBe(2); // 1.6.0: usage/runtime errors exit 2
    expect(bad.output).toContain('Unknown option: --nope');
  });

  it('CLI detects execution through symlinks via fs.realpathSync', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-scan-symlink-'));
    try {
      const cliTarget = path.resolve(__dirname, '../cli.ts');
      const symlinkPath = path.join(tmpDir, 'layout-scan');
      fs.symlinkSync(cliTarget, symlinkPath);

      expect(isDirectCliExecution(symlinkPath, false)).toBe(true);
      expect(isDirectCliExecution('/nonexistent/vitest.mjs', false)).toBe(false);

      // If dist/cli.cjs is built, verify real symlinked binary execution prints version
      const distCli = path.resolve(__dirname, '../../dist/cli.cjs');
      if (fs.existsSync(distCli)) {
        const binLink = path.join(tmpDir, 'layout-scan-bin');
        fs.symlinkSync(distCli, binLink);
        const stdout = execFileSync(process.execPath, [binLink, '--version'], {
          encoding: 'utf8',
        });
        expect(stdout.trim()).toBe(`layout-scan v${PKG_VERSION}`);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('CLI check <url> parses flags, formats agent/JSON reports, and exits 1 on layout bugs', async () => {
    const cleanReport: LayoutReport = {
      url: 'http://localhost:3000',
      timestamp: 1,
      viewport: { width: 375, height: 812 },
      clsTotal: 0,
      cls: [],
      overflow: [],
      sticky: [],
      stacking: [],
      totalIssues: 0,
    };

    const bugReport: LayoutReport = {
      ...cleanReport,
      overflow: [
        {
          type: 'overflow',
          selector: '#bad-table',
          overflowPx: 42,
          direction: 'right',
          rect: { left: 0, right: 417, width: 417 },
          viewportWidth: 375,
          message: 'Overflows',
          suggestedFix: 'Constrain #bad-table.',
        },
      ],
      totalIssues: 1,
    };

    const okRes = await runCliAsync(['check', 'http://localhost:3000', '--mobile'], {
      auditUrl: async (opts) => {
        expect(opts.viewports).toHaveLength(1);
        expect(opts.viewports?.[0]?.name).toBe('mobile');
        return { url: opts.url, passed: true, maxCls: 0.1, reports: [cleanReport] };
      },
    });
    expect(okRes.exitCode).toBe(0);
    expect(okRes.output).toContain('No layout bugs detected.');

    const failJsonRes = await runCliAsync(
      ['check', 'http://localhost:3000', '--desktop', '--max-cls', '0.05', '--json'],
      {
        auditUrl: async (opts) => {
          expect(opts.viewports?.[0]?.name).toBe('desktop');
          expect(opts.maxCls).toBe(0.05);
          return { url: opts.url, passed: false, maxCls: 0.05, reports: [bugReport] };
        },
      },
    );
    expect(failJsonRes.exitCode).toBe(1);
    const parsed = JSON.parse(failJsonRes.output) as LayoutReport;
    expect(parsed.overflow[0]?.selector).toBe('#bad-table');

    const missingUrl = await runCliAsync(['check']);
    expect(missingUrl.exitCode).toBe(2); // 1.6.0: usage/runtime errors exit 2
    expect(missingUrl.output).toContain('Missing target URL');
  });

  it('CLI mcp JSON-RPC 2.0 server handles initialize, notifications, tools/list, tools/call, and stdio streaming', async () => {
    const init = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    });
    expect(init?.result).toMatchObject({
      protocolVersion: '2025-03-26',
      serverInfo: { name: 'layout-scan', version: PKG_VERSION },
    });

    const notif = await handleMcpMessage({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(notif).toBeNull();

    const list = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const tools = (list?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toEqual([
      'audit_url',
      'get_layout_snapshot',
      'get_ci_guard',
    ]);

    const ciGuard = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'get_ci_guard',
        arguments: { targetUrl: 'http://localhost:4321', maxCls: 0.05, mode: 'playwright' },
      },
    });
    const ciText = (ciGuard?.result as { content: Array<{ text: string }> }).content[0]?.text;
    expect(ciText).toContain('http://localhost:4321');
    expect(ciText).toContain('maxCls: 0.05');

    const auditCall = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'audit_url',
          arguments: { url: 'http://localhost:3000', viewport: 'mobile' },
        },
      },
      {
        auditUrl: async (opts) => ({
          url: opts.url,
          passed: true,
          maxCls: 0.1,
          reports: [
            {
              url: opts.url,
              timestamp: 1,
              viewport: { width: 375, height: 812 },
              clsTotal: 0,
              cls: [],
              overflow: [],
              sticky: [],
              stacking: [],
              totalIssues: 0,
            },
          ],
        }),
      },
    );
    expect((auditCall?.result as { isError: boolean }).isError).toBe(false);
    expect(
      (auditCall?.result as { content: Array<{ text: string }> }).content[0]?.text,
    ).toContain('Status: PASS');

    // Real stdio framing test over PassThrough streams
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const chunks: string[] = [];
    stdout.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));

    startMcpStdioServer(stdin, stdout);
    stdin.write('{"jsonrpc":"2.0","id":10,"method":"ping"}\n');
    stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    stdin.write('{"jsonrpc":"2.0","id":11,"method":"unknown/method"}\n');
    stdin.end();

    await new Promise((resolve) => setTimeout(resolve, 25));
    const lines = chunks.join('').trim().split('\n').map((l) => JSON.parse(l) as { id: number; error?: { code: number } });
    expect(lines).toHaveLength(2);
    expect(lines[0]?.id).toBe(10);
    expect(lines[1]?.id).toBe(11);
    expect(lines[1]?.error?.code).toBe(-32601);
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

  it('formatGitHubPrComment formats passing, failing, multi-viewport, and screenshotUrl Markdown cleanly', () => {
    expect(formatGitHubPrCommentFromPlaywright).toBe(formatGitHubPrComment);

    const mobilePass: LayoutReport = {
      url: 'https://staging.example.com/pricing',
      timestamp: 1000,
      viewport: { width: 375, height: 812 },
      clsTotal: 0.02,
      cls: [],
      overflow: [],
      sticky: [],
      stacking: [],
      totalIssues: 0,
    };

    const passingMd = formatGitHubPrComment(mobilePass);
    expect(passingMd).toContain('✅ layout-scan Passed');
    expect(passingMd).toContain('| Viewport | CLS | Overflow | Sticky | Stacking | Status |');
    expect(passingMd).toContain('| 375x812 | 0.020 | 0 | 0 | 0 | ✅ Pass |');
    expect(passingMd).toContain('<details>');
    expect(passingMd).toContain('No layout bugs detected.');
    expect(passingMd).not.toContain('![Layout Scan]');

    const desktopFail: LayoutReport = {
      url: 'https://staging.example.com/pricing',
      timestamp: 1001,
      viewport: { width: 1280, height: 800 },
      clsTotal: 0.24,
      cls: [],
      overflow: [
        {
          type: 'overflow',
          selector: '#pricing-table',
          overflowPx: 140,
          direction: 'right',
          rect: { left: 0, right: 1420, width: 1420 },
          viewportWidth: 1280,
          message: 'Overflows right edge',
          suggestedFix: 'Wrap #pricing-table in overflow-x: auto.',
        },
      ],
      sticky: [
        {
          type: 'sticky',
          selector: '#sticky-bar',
          reason: 'ancestor-overflow',
          blockingSelector: '#shell',
          overflowProperty: 'overflow',
          overflowValue: 'hidden',
          message: 'Blocked',
          suggestedFix: 'Replace overflow: hidden with overflow: clip on #shell.',
        },
      ],
      stacking: [],
      totalIssues: 2,
    };

    const failingSingleMd = formatGitHubPrComment(desktopFail, {
      title: 'Checkout Layout Gate',
      screenshotUrl: 'https://cdn.example.com/artifacts/layout.png',
    });
    expect(failingSingleMd).toContain('❌ Checkout Layout Gate Failed');
    expect(failingSingleMd).toContain('| 1280x800 | 0.240 | 1 | 1 | 0 | ❌ Fail |');
    expect(failingSingleMd).toContain('![Layout Scan](https://cdn.example.com/artifacts/layout.png)');
    expect(failingSingleMd).toContain('Replace overflow: hidden with overflow: clip on #shell.');

    const multiViewportMd = formatGitHubPrComment([mobilePass, desktopFail], {
      url: 'https://pr-42.example.com',
      maxCls: 0.1,
    });
    expect(multiViewportMd).toContain('❌ layout-scan Failed');
    expect(multiViewportMd).toContain('`https://pr-42.example.com`');
    expect(multiViewportMd).toContain('| 375x812 | 0.020 | 0 | 0 | 0 | ✅ Pass |');
    expect(multiViewportMd).toContain('| 1280x800 | 0.240 | 1 | 1 | 0 | ❌ Fail |');
    expect(multiViewportMd).toContain('2 issues across 2 viewports');
  });

  it('captureAnnotatedScreenshot injects red/amber/violet overlays with numbered badges, calls page.screenshot, and cleans up', async () => {
    const ovEl = document.createElement('div');
    ovEl.id = 'ov-offender';
    mockRect(ovEl, { left: 0, top: 10, width: 450, height: 40 });

    const stickyBlocker = document.createElement('div');
    stickyBlocker.id = 'sticky-blocker';
    mockRect(stickyBlocker, { left: 12, top: 80, width: 320, height: 120 });

    const trappedEl = document.createElement('div');
    trappedEl.id = 'trapped-popover';
    mockRect(trappedEl, { left: 40, top: 220, width: 160, height: 60 });

    document.body.append(ovEl, stickyBlocker, trappedEl);

    const sampleReport: LayoutReport = {
      url: 'http://localhost:3000',
      timestamp: 1,
      viewport: { width: 375, height: 812 },
      clsTotal: 0,
      cls: [],
      overflow: [
        {
          type: 'overflow',
          selector: '#ov-offender',
          overflowPx: 75,
          direction: 'right',
          rect: { left: 0, right: 450, width: 450 },
          viewportWidth: 375,
          message: 'Overflow',
          suggestedFix: 'Fix width',
        },
      ],
      sticky: [
        {
          type: 'sticky',
          selector: '#sticky-bar',
          reason: 'ancestor-overflow',
          blockingSelector: '#sticky-blocker',
          overflowProperty: 'overflow',
          overflowValue: 'hidden',
          message: 'Blocked',
          suggestedFix: 'Use clip',
        },
      ],
      stacking: [
        {
          type: 'stacking',
          selector: '#trapped-popover',
          zIndex: 9999,
          trappedBySelector: '#trap-card',
          trappedByReason: 'transform',
          trappedByProperty: 'transform',
          trappedByValue: 'translateZ(0)',
          trappedByZIndex: 'auto',
          stackingChain: [],
          message: 'Trapped',
          suggestedFix: 'Remove transform',
        },
      ],
      totalIssues: 3,
    };

    // 1. Missing page.screenshot returns null cleanly
    const noShotPage: PageLike = {
      evaluate: async (fn, arg) => fn(arg as never),
    };
    expect(await captureAnnotatedScreenshot(noShotPage, sampleReport)).toBeNull();

    // 2. Full annotation + screenshot + cleanup flow
    let observedOverlayHtmlDuringScreenshot = '';
    let observedItemsCount = 0;
    let observedBadges: string[] = [];
    let observedColors: string[] = [];

    const mockBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const screenshotSpy = vi.fn(async () => {
      const overlay = document.getElementById('__layout-scan-screenshot-overlay');
      observedOverlayHtmlDuringScreenshot = overlay?.outerHTML ?? '';
      const boxes = Array.from(
        overlay?.querySelectorAll('[data-layout-scan-overlay-item]') ?? [],
      );
      observedItemsCount = boxes.length;
      observedColors = boxes.map(
        (b) => b.getAttribute('data-layout-scan-color') ?? '',
      );
      observedBadges = Array.from(
        overlay?.querySelectorAll('[data-layout-scan-badge]') ?? [],
      ).map((b) => b.textContent ?? '');
      return mockBytes;
    });

    const mockPage: PageLike = {
      evaluate: async (fn, arg) => fn(arg as never),
      screenshot: screenshotSpy,
    };

    const result = await captureAnnotatedScreenshot(
      mockPage,
      sampleReport,
      'artifacts/annotated.png',
      { fullPage: true },
    );

    expect(result).toEqual(mockBytes);
    expect(screenshotSpy).toHaveBeenCalledWith({
      type: 'png',
      path: 'artifacts/annotated.png',
      fullPage: true,
    });
    expect(observedOverlayHtmlDuringScreenshot).toContain('data-layout-scan-ignore="true"');
    expect(observedItemsCount).toBe(3);
    expect(observedColors).toEqual(['#ef4444', '#f59e0b', '#8b5cf6']);
    expect(observedBadges[0]).toContain('#1');
    expect(observedBadges[1]).toContain('#2');
    expect(observedBadges[2]).toContain('#3');
    // Overlay container must be cleaned up afterward
    expect(document.getElementById('__layout-scan-screenshot-overlay')).toBeNull();

    // 3. cleanup: false preserves overlay
    await captureAnnotatedScreenshot(mockPage, sampleReport, undefined, {
      cleanup: false,
    });
    expect(document.getElementById('__layout-scan-screenshot-overlay')).not.toBeNull();
  });

  it('CLI check supports --pr-comment and --screenshot flags and validates --screenshot path', async () => {
    const failingReport: LayoutReport = {
      url: 'http://localhost:3000',
      timestamp: 1,
      viewport: { width: 375, height: 812 },
      clsTotal: 0.15,
      cls: [],
      overflow: [
        {
          type: 'overflow',
          selector: '#wide-banner',
          overflowPx: 50,
          direction: 'right',
          rect: { left: 0, right: 425, width: 425 },
          viewportWidth: 375,
          message: 'Overflows',
          suggestedFix: 'Add max-width: 100% on #wide-banner.',
        },
      ],
      sticky: [],
      stacking: [],
      totalIssues: 1,
    };

    let receivedScreenshotPath: string | undefined;
    const prRes = await runCliAsync(
      [
        'check',
        'http://localhost:3000',
        '--mobile',
        '--screenshot=ci/layout-shot.png',
        '--pr-comment',
      ],
      {
        auditUrl: async (opts) => {
          receivedScreenshotPath = opts.screenshotPath;
          return {
            url: opts.url,
            passed: false,
            maxCls: opts.maxCls ?? 0.1,
            reports: [failingReport],
          };
        },
      },
    );

    expect(receivedScreenshotPath).toBe('ci/layout-shot.png');
    expect(prRes.exitCode).toBe(1);
    expect(prRes.output).toContain('## ❌ layout-scan Failed');
    expect(prRes.output).toContain('| 375x812 | 0.150 | 1 | 0 | 0 | ❌ Fail |');
    // A local screenshot path would be a broken image on GitHub: it is mentioned as an artifact instead.
    expect(prRes.output).not.toContain('![Layout Scan]');
    expect(prRes.output).toContain('`layout-shot.png`');
    expect(prRes.stream).toBe('stdout');
    expect(prRes.output).toContain('Add max-width: 100% on #wide-banner.');

    const missingPathRes = await runCliAsync([
      'check',
      'http://localhost:3000',
      '--screenshot',
    ]);
    expect(missingPathRes.exitCode).toBe(2); // 1.6.0: usage/runtime errors exit 2
    expect(missingPathRes.output).toContain('Missing file path for --screenshot');
  });

  it('formatGitHubPrComment renders passing multi-viewport reports with custom title and url', () => {
    const mobileClean: LayoutReport = {
      url: 'http://localhost:3000',
      timestamp: 10,
      viewport: { width: 375, height: 812 },
      clsTotal: 0,
      cls: [],
      overflow: [],
      sticky: [],
      stacking: [],
      totalIssues: 0,
    };

    const desktopClean: LayoutReport = {
      url: 'http://localhost:3000',
      timestamp: 11,
      viewport: { width: 1280, height: 800 },
      clsTotal: 0.03,
      cls: [],
      overflow: [],
      sticky: [],
      stacking: [],
      totalIssues: 0,
    };

    const md = formatGitHubPrComment([mobileClean, desktopClean], {
      title: 'Storefront Layout Gate',
      url: 'https://preview-99.example.com/cart',
    });

    expect(md).toContain('## ✅ Storefront Layout Gate Passed');
    expect(md).toContain('**URL:** `https://preview-99.example.com/cart`');
    expect(md).toContain('**Max CLS:** `0.1`');
    expect(md).toContain('0 issues across 2 viewports');
    expect(md).toContain('| 375x812 | 0.000 | 0 | 0 | 0 | ✅ Pass |');
    expect(md).toContain('| 1280x800 | 0.030 | 0 | 0 | 0 | ✅ Pass |');
    expect(md).toContain('<summary>Layout Scan Diagnostics (0 issues)</summary>');
    expect(md).toContain('No layout bugs detected.');

    const emptyMd = formatGitHubPrComment([], { title: 'Empty Gate' });
    expect(emptyMd).toContain('## ⚠️ Empty Gate — No Reports');
  });

  it('captureAnnotatedScreenshot handles missing screenshot, cleanup: false, and cleans up overlay when page.screenshot throws', async () => {
    const offender = document.createElement('div');
    offender.id = 'ov-throw-target';
    mockRect(offender, { left: 0, top: 20, width: 460, height: 50 });
    document.body.appendChild(offender);

    const report: LayoutReport = {
      url: 'http://localhost:3000',
      timestamp: 1,
      viewport: { width: 375, height: 812 },
      clsTotal: 0,
      cls: [],
      overflow: [
        {
          type: 'overflow',
          selector: '#ov-throw-target',
          overflowPx: 85,
          direction: 'right',
          rect: { left: 0, right: 460, width: 460 },
          viewportWidth: 375,
          message: 'Overflows viewport',
          suggestedFix: 'Set max-width: 100%',
        },
      ],
      sticky: [],
      stacking: [],
      totalIssues: 1,
    };

    const evaluateSpy = vi.fn(async (fn: (arg: never) => unknown, arg?: unknown) =>
      fn(arg as never),
    );
    const noShotPage: PageLike = {
      evaluate: evaluateSpy as PageLike['evaluate'],
    };
    expect(await captureAnnotatedScreenshot(noShotPage, report)).toBeNull();
    expect(evaluateSpy).not.toHaveBeenCalled();
    expect(document.getElementById('__layout-scan-screenshot-overlay')).toBeNull();

    // cleanup: false preserves injected overlay after screenshot succeeds
    const okBytes = new Uint8Array([1, 2, 3]);
    const preservePage: PageLike = {
      evaluate: async (fn, arg) => fn(arg as never),
      screenshot: async () => okBytes,
    };
    expect(
      await captureAnnotatedScreenshot(preservePage, report, undefined, {
        cleanup: false,
      }),
    ).toEqual(okBytes);
    expect(document.getElementById('__layout-scan-screenshot-overlay')).not.toBeNull();
    document.getElementById('__layout-scan-screenshot-overlay')?.remove();

    // When page.screenshot() throws with default cleanup, finally still removes the overlay
    let sawOverlayBeforeThrow = false;
    const throwingPage: PageLike = {
      evaluate: async (fn, arg) => fn(arg as never),
      screenshot: async () => {
        sawOverlayBeforeThrow =
          document.getElementById('__layout-scan-screenshot-overlay') !== null;
        throw new Error('Screenshot buffer timeout');
      },
    };
    await expect(captureAnnotatedScreenshot(throwingPage, report)).rejects.toThrow(
      'Screenshot buffer timeout',
    );
    expect(sawOverlayBeforeThrow).toBe(true);
    expect(document.getElementById('__layout-scan-screenshot-overlay')).toBeNull();

    // When cleanup: false and page.screenshot() throws, overlay remains intact
    await expect(
      captureAnnotatedScreenshot(throwingPage, report, undefined, { cleanup: false }),
    ).rejects.toThrow('Screenshot buffer timeout');
    expect(document.getElementById('__layout-scan-screenshot-overlay')).not.toBeNull();
  });

  it('CLI --max-cls 0 enforces strict failure threshold and --json preserves single vs multi-viewport shapes', async () => {
    const cleanMobile: LayoutReport = {
      url: 'http://localhost:3000',
      timestamp: 1,
      viewport: { width: 375, height: 812 },
      clsTotal: 0,
      cls: [],
      overflow: [],
      sticky: [],
      stacking: [],
      totalIssues: 0,
    };
    const microShiftDesktop: LayoutReport = {
      url: 'http://localhost:3000',
      timestamp: 2,
      viewport: { width: 1280, height: 800 },
      clsTotal: 0.001,
      cls: [],
      overflow: [],
      sticky: [],
      stacking: [],
      totalIssues: 0,
    };

    // Multi-viewport --json shape returns AuditUrlResult { url, passed, maxCls, reports }
    const multiRes = await runCliAsync(
      ['check', 'http://localhost:3000', '--max-cls', '0', '--json'],
      {
        auditUrl: async (opts) => {
          expect(opts.maxCls).toBe(0);
          expect(opts.viewports).toHaveLength(2);
          return {
            url: opts.url,
            passed: false,
            maxCls: opts.maxCls ?? 0.1,
            reports: [cleanMobile, microShiftDesktop],
          };
        },
      },
    );
    expect(multiRes.exitCode).toBe(1);
    const multiJson = JSON.parse(multiRes.output) as {
      url: string;
      passed: boolean;
      maxCls: number;
      reports: LayoutReport[];
    };
    expect(multiJson.url).toBe('http://localhost:3000');
    expect(multiJson.passed).toBe(false);
    expect(multiJson.maxCls).toBe(0);
    expect(multiJson.reports).toHaveLength(2);
    expect(multiJson.reports[1]?.clsTotal).toBe(0.001);

    // Single-viewport --json shape returns a single LayoutReport object
    const singleRes = await runCliAsync(
      ['check', 'http://localhost:3000', '--mobile', '--max-cls=0', '--json'],
      {
        auditUrl: async (opts) => {
          expect(opts.maxCls).toBe(0);
          expect(opts.viewports).toHaveLength(1);
          return {
            url: opts.url,
            passed: true,
            maxCls: opts.maxCls ?? 0.1,
            reports: [cleanMobile],
          };
        },
      },
    );
    expect(singleRes.exitCode).toBe(0);
    const singleJson = JSON.parse(singleRes.output) as LayoutReport & {
      reports?: unknown;
    };
    expect(singleJson.reports).toBeUndefined();
    expect(singleJson.viewport).toEqual({ width: 375, height: 812 });
    expect(singleJson.clsTotal).toBe(0);

    // Strict maxCls: 0 also fails PR comment and expectNoLayoutBugs on any non-zero CLS
    const strictPr = formatGitHubPrComment(microShiftDesktop, { maxCls: 0 });
    expect(strictPr).toContain('## ❌ layout-scan Failed');
    expect(strictPr).toContain('**Max CLS:** `0`');
    expect(strictPr).toContain('| 1280x800 | 0.001 | 0 | 0 | 0 | ❌ Fail |');

    const shiftedEl = document.createElement('div');
    shiftedEl.id = 'micro-cls';
    document.body.appendChild(shiftedEl);
    mockRect(shiftedEl, { width: 200, height: 40 });
    vi.spyOn(performance, 'getEntriesByType').mockImplementation((type: string) => {
      if (type !== 'layout-shift') return [];
      return [
        {
          name: 'layout-shift',
          entryType: 'layout-shift',
          startTime: 100,
          duration: 0,
          value: 0.001,
          hadRecentInput: false,
          sources: [
            {
              node: shiftedEl,
              previousRect: { x: 0, y: 0, width: 200, height: 40 },
              currentRect: { x: 0, y: 4, width: 200, height: 40 },
            },
          ],
          toJSON: () => ({}),
        } as unknown as PerformanceEntry,
      ];
    });
    const mockPage: PageLike = { evaluate: async (fn, arg) => fn(arg as never) };
    await expect(expectNoLayoutBugs(mockPage, { maxCls: 0 })).rejects.toThrow(/## CLS/);

    const badCls = await runCliAsync(['check', 'http://localhost:3000', '--max-cls', '-0.1']);
    expect(badCls.exitCode).toBe(2); // 1.6.0: usage/runtime errors exit 2
    expect(badCls.output).toContain('Invalid --max-cls value: -0.1');
  });

  it('diffLayoutReports and formatDiffForAgent detect regressions, resolutions, unchanged issues, and CLS deltas', () => {
    const baseOverflow = {
      type: 'overflow' as const,
      selector: '#persisting-table',
      overflowPx: 20,
      direction: 'right' as const,
      rect: { left: 0, right: 395, width: 395 },
      viewportWidth: 375,
      message: 'Table overflows',
      suggestedFix: 'Wrap #persisting-table in overflow-x: auto.',
    };
    const resolvedSticky = {
      type: 'sticky' as const,
      selector: '#old-sticky',
      reason: 'ancestor-overflow' as const,
      blockingSelector: '#old-shell',
      overflowProperty: 'overflow',
      overflowValue: 'hidden',
      message: 'Blocked sticky',
      suggestedFix: 'Use overflow: clip on #old-shell.',
    };
    const addedStacking = {
      type: 'stacking' as const,
      selector: '#new-dropdown',
      zIndex: 999,
      severity: 'high' as const,
      trappedBySelector: '#card-transform',
      trappedByReason: 'transform',
      trappedByProperty: 'transform',
      trappedByValue: 'translateZ(0)',
      trappedByZIndex: 'auto',
      stackingChain: [],
      message: 'Dropdown trapped',
      suggestedFix: 'Move #new-dropdown outside #card-transform.',
    };

    const baseline: LayoutReport = {
      url: 'http://localhost:3000/checkout',
      timestamp: 1000,
      viewport: { width: 375, height: 812 },
      clsTotal: 0.02,
      cls: [],
      overflow: [baseOverflow],
      sticky: [resolvedSticky],
      stacking: [],
      totalIssues: 2,
    };

    const current: LayoutReport = {
      url: 'http://localhost:3000/checkout',
      timestamp: 2000,
      viewport: { width: 375, height: 812 },
      clsTotal: 0.14,
      cls: [],
      overflow: [{ ...baseOverflow, overflowPx: 24 }],
      sticky: [],
      stacking: [addedStacking],
      totalIssues: 2,
    };

    const diff: LayoutReportDiff = diffLayoutReports(baseline, current);
    expect(diff.overflow.added).toHaveLength(0);
    expect(diff.overflow.unchanged).toHaveLength(1);
    expect(diff.sticky.resolved).toHaveLength(1);
    expect(diff.stacking.added).toHaveLength(1);
    expect(diff.addedCount).toBe(1);
    expect(diff.resolvedCount).toBe(1);
    expect(diff.unchangedCount).toBe(1);
    expect(diff.clsDelta).toBe(0.12);
    expect(diff.clsRegressed).toBe(true);
    expect(diff.hasRegressions).toBe(true);

    const agentText = formatDiffForAgent(diff);
    expect(agentText).toContain('[layout-scan diff]');
    expect(agentText).toContain('+1 new, -1 resolved, 1 persisting');
    expect(agentText).toContain('[CLS REGRESSION]');
    expect(agentText).toContain('## NEW REGRESSIONS');
    expect(agentText).toContain('#new-dropdown');
    expect(agentText).toContain('## RESOLVED');
    expect(agentText).toContain('#old-sticky');

    // Identical reports have no regressions
    const cleanDiff = diffLayoutReports(baseline, baseline);
    expect(cleanDiff.hasRegressions).toBe(false);
    expect(cleanDiff.clsRegressed).toBe(false);
    expect(cleanDiff.clsDelta).toBe(0);
    expect(formatDiffForAgent(cleanDiff)).toContain('No layout regressions or changes detected.');

    // Custom clsRegressionThreshold respects small CLS bumps when lowered
    const sensitiveClsDiff = diffLayoutReports(
      baseline,
      { ...baseline, clsTotal: 0.04 },
      { clsRegressionThreshold: 0.01 },
    );
    expect(sensitiveClsDiff.clsDelta).toBe(0.02);
    expect(sensitiveClsDiff.clsRegressed).toBe(true);
    expect(sensitiveClsDiff.hasRegressions).toBe(true);
  });

  it('formatSarif produces SARIF 2.1.0 output with all 4 rules, React locations, URL fallback, and properties', () => {
    const report: LayoutReport = {
      url: 'https://app.example.com/pricing',
      timestamp: 1234,
      viewport: { width: 375, height: 812 },
      clsTotal: 0.16,
      cls: [
        {
          type: 'cls',
          value: 0.16,
          startTime: 450,
          hadRecentInput: false,
          sources: [
            {
              selector: '#promo-banner',
              previousRect: { x: 0, y: 0, width: 375, height: 0 },
              currentRect: { x: 0, y: 0, width: 375, height: 80 },
              dx: 0,
              dy: 80,
              reactSource: {
                componentName: 'PromoBanner',
                fileName: 'src/components/PromoBanner.tsx',
                lineNumber: 18,
                columnNumber: 5,
              },
            },
          ],
          message: 'Banner shifted layout by 80px',
          suggestedFix: 'Reserve min-height: 80px on #promo-banner.',
        },
      ],
      overflow: [
        {
          type: 'overflow',
          selector: '#pricing-table',
          overflowPx: 48,
          direction: 'right',
          rect: { left: 0, right: 423, width: 423 },
          viewportWidth: 375,
          message: 'Pricing table overflows viewport by 48px',
          suggestedFix: 'Add overflow-x: auto to wrapper.',
        },
      ],
      sticky: [
        {
          type: 'sticky',
          selector: '#plan-header',
          reason: 'ancestor-overflow',
          blockingSelector: '#page-shell',
          overflowProperty: 'overflow',
          overflowValue: 'hidden',
          reactSource: {
            componentName: 'PlanHeader',
            fileName: 'src/components/PlanHeader.tsx',
            lineNumber: 42,
          },
          message: 'Sticky header blocked by #page-shell overflow: hidden',
          suggestedFix: 'Change #page-shell to overflow: clip.',
        },
      ],
      stacking: [
        {
          type: 'stacking',
          selector: '#tooltip',
          zIndex: 9999,
          severity: 'high',
          trappedBySelector: '#hero-card',
          trappedByReason: 'transform',
          trappedByProperty: 'transform',
          trappedByValue: 'translateY(0)',
          trappedByZIndex: 'auto',
          stackingChain: [],
          message: 'Tooltip trapped inside #hero-card',
          suggestedFix: 'Portal #tooltip to document.body.',
        },
      ],
      totalIssues: 4,
    };

    const sarif: SarifLog = formatSarif(report, { toolVersion: '1.3.0' });
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.$schema).toContain('sarif-schema-2.1.0.json');
    expect(sarif.runs).toHaveLength(1);

    const driver = sarif.runs[0]!.tool.driver;
    expect(driver.name).toBe('layout-scan');
    expect(driver.version).toBe('1.3.0');
    expect(driver.rules.map((r) => r.id)).toEqual([
      'layout-scan/overflow',
      'layout-scan/broken-sticky',
      'layout-scan/trapped-z-index',
      'layout-scan/cls',
      'layout-scan/touch-target',
      'layout-scan/contrast',
    ]);

    const results = sarif.runs[0]!.results;
    expect(results).toHaveLength(4);

    // Overflow without React source falls back to report.url
    const overflowRes = results.find((r) => r.ruleId === 'layout-scan/overflow')!;
    expect(overflowRes.level).toBe('error');
    expect(overflowRes.locations[0]?.physicalLocation.artifactLocation.uri).toBe(
      'https://app.example.com/pricing',
    );
    expect(overflowRes.properties.overflowPx).toBe(48);

    // Sticky with React source uses fileName + startLine + logicalLocations
    const stickyRes = results.find((r) => r.ruleId === 'layout-scan/broken-sticky')!;
    expect(stickyRes.level).toBe('warning');
    expect(stickyRes.locations[0]?.physicalLocation.artifactLocation.uri).toBe(
      'src/components/PlanHeader.tsx',
    );
    expect(stickyRes.locations[0]?.physicalLocation.region?.startLine).toBe(42);
    expect(stickyRes.locations[0]?.logicalLocations?.[0]?.name).toBe('PlanHeader');

    // Stacking high severity maps to error
    const stackingRes = results.find((r) => r.ruleId === 'layout-scan/trapped-z-index')!;
    expect(stackingRes.level).toBe('error');
    expect(stackingRes.properties.trappedBySelector).toBe('#hero-card');

    // CLS includes startLine + startColumn and clsValue property
    const clsRes = results.find((r) => r.ruleId === 'layout-scan/cls')!;
    expect(clsRes.level).toBe('error');
    expect(clsRes.locations[0]?.physicalLocation.region).toEqual({
      startLine: 18,
      startColumn: 5,
    });
    expect(clsRes.properties.clsValue).toBe(0.16);
  });

  it('CLI check supports --format sarif and validates invalid --format values', async () => {
    const failingReport: LayoutReport = {
      url: 'http://localhost:3000',
      timestamp: 1,
      viewport: { width: 375, height: 812 },
      clsTotal: 0,
      cls: [],
      overflow: [
        {
          type: 'overflow',
          selector: '#wide-el',
          overflowPx: 30,
          direction: 'right',
          rect: { left: 0, right: 405, width: 405 },
          viewportWidth: 375,
          message: 'Wide element overflows',
          suggestedFix: 'Set max-width: 100%',
        },
      ],
      sticky: [],
      stacking: [],
      totalIssues: 1,
    };

    const sarifRes = await runCliAsync(
      ['check', 'http://localhost:3000', '--mobile', '--format', 'sarif'],
      {
        auditUrl: async (opts) => ({
          url: opts.url,
          passed: false,
          maxCls: 0.1,
          reports: [failingReport],
        }),
      },
    );
    expect(sarifRes.exitCode).toBe(1);
    const parsedSarif = JSON.parse(sarifRes.output) as SarifLog;
    expect(parsedSarif.version).toBe('2.1.0');
    expect(parsedSarif.runs[0]?.results).toHaveLength(1);
    expect(parsedSarif.runs[0]?.results[0]?.ruleId).toBe('layout-scan/overflow');

    const badFormat = await runCliAsync([
      'check',
      'http://localhost:3000',
      '--format=xml',
    ]);
    expect(badFormat.exitCode).toBe(2); // 1.6.0: usage/runtime errors exit 2
    expect(badFormat.output).toContain('Invalid --format value');
  });
});
