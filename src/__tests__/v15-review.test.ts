import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findLowContrastElements, findSmallTouchTargets, scanLayout, stopLayoutScan } from '../index';

function mockRect(
  el: Element,
  rect: { left?: number; top?: number; width: number; height: number },
): void {
  const left = rect.left ?? 0;
  const top = rect.top ?? 0;
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: left,
      y: top,
      left,
      top,
      right: left + rect.width,
      bottom: top + rect.height,
      width: rect.width,
      height: rect.height,
      toJSON: () => ({}),
    }),
  });
}

function setViewport(width: number, height = 812): void {
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

describe('v1.5.0 review fixes', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    setViewport(375);
    Object.defineProperty(window, 'scrollX', { configurable: true, value: 0 });
    Object.defineProperty(window, 'pageXOffset', { configurable: true, value: 0 });
  });

  afterEach(() => {
    stopLayoutScan();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('touch targets follow WCAG 2.2 SC 2.5.8 exceptions', () => {
    it('exempts inline links inside a sentence but still reports standalone small links', () => {
      const p = document.createElement('p');
      p.append('Read our ');
      const inline = document.createElement('a');
      inline.id = 'inline-link';
      inline.href = '/terms';
      inline.textContent = 'terms';
      mockRect(inline, { left: 70, top: 10, width: 40, height: 18 });
      p.append(inline, ' before continuing.');

      // Inline link wrapped in <strong> is still part of the sentence.
      const p2 = document.createElement('p');
      p2.append('See ');
      const strong = document.createElement('strong');
      const wrapped = document.createElement('a');
      wrapped.id = 'wrapped-link';
      wrapped.href = '/docs';
      wrapped.textContent = 'docs';
      mockRect(wrapped, { left: 40, top: 60, width: 30, height: 18 });
      strong.appendChild(wrapped);
      p2.append(strong, ' for details.');

      const nav = document.createElement('nav');
      const standalone = document.createElement('a');
      standalone.id = 'standalone-link';
      standalone.href = '/home';
      standalone.textContent = 'Home';
      mockRect(standalone, { left: 10, top: 200, width: 40, height: 18 });
      nav.appendChild(standalone);

      document.body.append(p, p2, nav);

      const selectors = findSmallTouchTargets(document).map((i) => i.selector);
      expect(selectors).not.toContain('#inline-link');
      expect(selectors).not.toContain('#wrapped-link');
      expect(selectors).toContain('#standalone-link');
    });

    it('skips visually hidden (sr-only) skip links and clip-rect hidden controls', () => {
      const skip = document.createElement('a');
      skip.id = 'skip-link';
      skip.href = '#main';
      skip.textContent = 'Skip to content';
      skip.style.position = 'absolute';
      mockRect(skip, { left: 0, top: 0, width: 1, height: 1 });

      const clipped = document.createElement('button');
      clipped.id = 'clipped-btn';
      clipped.textContent = 'Hidden action';
      clipped.style.position = 'absolute';
      clipped.style.clip = 'rect(0px, 0px, 0px, 0px)';
      mockRect(clipped, { left: 0, top: 40, width: 10, height: 10 });

      document.body.append(skip, clipped);
      expect(findSmallTouchTargets(document)).toEqual([]);
    });

    it('classifies isolated undersized targets as warnings (spacing exception) and crowded ones as errors', () => {
      // Two 16px icons whose centres are 30px apart: 24px circles do not intersect => pass AA.
      const a = document.createElement('button');
      a.id = 'spaced-a';
      mockRect(a, { left: 10, top: 10, width: 16, height: 16 });
      const b = document.createElement('button');
      b.id = 'spaced-b';
      mockRect(b, { left: 40, top: 10, width: 16, height: 16 });

      // Two 16px icons 4px apart => circles intersect => AA error + crowded.
      const c = document.createElement('button');
      c.id = 'tight-c';
      mockRect(c, { left: 10, top: 200, width: 16, height: 16 });
      const d = document.createElement('button');
      d.id = 'tight-d';
      mockRect(d, { left: 30, top: 200, width: 16, height: 16 });

      // 16px icon 2px from a large 48px button: its 12px-radius circle overlaps the button => error.
      const e = document.createElement('button');
      e.id = 'near-large';
      mockRect(e, { left: 10, top: 400, width: 16, height: 16 });
      const big = document.createElement('button');
      big.id = 'big';
      mockRect(big, { left: 28, top: 390, width: 48, height: 48 });

      document.body.append(a, b, c, d, e, big);
      const bySel = new Map(findSmallTouchTargets(document, 44).map((i) => [i.selector, i]));

      expect(bySel.get('#spaced-a')).toMatchObject({ severity: 'warning', spacingException: true });
      expect(bySel.get('#spaced-b')).toMatchObject({ severity: 'warning', spacingException: true });
      expect(bySel.get('#tight-c')).toMatchObject({
        severity: 'error',
        crowded: true,
        nearestNeighborSelector: '#tight-d',
      });
      expect(bySel.get('#near-large')).toMatchObject({
        severity: 'error',
        crowded: true,
        nearestNeighborSelector: '#big',
        nearestNeighborGapPx: 2,
      });
      expect(bySel.has('#big')).toBe(false);
    });
  });

  describe('contrast skips text that is not visibly rendered', () => {
    it('ignores color: transparent text and sr-only text', () => {
      const transparent = document.createElement('span');
      transparent.id = 'transparent-text';
      transparent.textContent = 'Image replacement';
      transparent.style.color = 'transparent';
      mockRect(transparent, { width: 120, height: 20 });

      const srOnly = document.createElement('span');
      srOnly.id = 'sr-only-text';
      srOnly.textContent = 'Screen reader label';
      srOnly.style.color = '#eeeeee';
      srOnly.style.position = 'absolute';
      srOnly.style.clip = 'rect(0 0 0 0)';
      mockRect(srOnly, { width: 1, height: 1 });

      const visibleLow = document.createElement('span');
      visibleLow.id = 'visible-low';
      visibleLow.textContent = 'Faint caption';
      visibleLow.style.color = '#eeeeee';
      mockRect(visibleLow, { width: 120, height: 20 });

      document.body.append(transparent, srOnly, visibleLow);
      const selectors = findLowContrastElements(document).map((i) => i.selector);
      expect(selectors).toEqual(['#visible-low']);
      expect(scanLayout().contrast?.map((i) => i.selector)).toEqual(['#visible-low']);
    });
  });
});

describe('diff fingerprints', () => {
  it('matches a touch target whose severity was re-classified instead of reporting added + resolved', async () => {
    const { diffLayoutReports } = await import('../index');
    const base = {
      url: 'http://localhost/',
      timestamp: 0,
      viewport: { width: 375, height: 812 },
      clsTotal: 0,
      cls: [],
      overflow: [],
      sticky: [],
      stacking: [],
      totalIssues: 1,
    };
    const issue = {
      type: 'touch-target' as const,
      selector: '#icon',
      width: 20,
      height: 20,
      minRequired: 44,
      severity: 'error' as const,
      message: 'm',
      suggestedFix: 'f',
    };
    const diff = diffLayoutReports(
      { ...base, touchTargets: [issue] },
      { ...base, touchTargets: [{ ...issue, severity: 'warning', spacingException: true }] },
    );
    expect(diff.touchTargets.added).toHaveLength(0);
    expect(diff.touchTargets.resolved).toHaveLength(0);
    expect(diff.hasRegressions).toBe(false);
  });
});
