import { afterEach, describe, expect, it, vi } from 'vitest';
import { toSingleLine, safeReactSource } from '../core/text-safety';
import { formatGitHubAnnotations } from '../core/github-annotations';
import { formatSarif } from '../core/sarif';
import { toTrustedReport } from '../core/page-audit';
import {
  findBrokenSticky,
  findLowContrastElements,
  findOverflowElements,
  findSmallTouchTargets,
  findTrappedZIndexElements,
} from '../index';

const place = (el: Element | null, width: number, height: number): void => {
  if (!el) throw new Error('missing element');
  el.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
};

const contrastOf = (style: string) => {
  document.body.innerHTML = `<p id="t" style="${style}">Text</p>`;
  place(document.getElementById('t'), 100, 20);
  return findLowContrastElements()[0];
};

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('detectors without a DOM (SSR)', () => {
  it('return [] when called without arguments', () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('document', undefined);
    for (const find of [
      findOverflowElements,
      findBrokenSticky,
      findTrappedZIndexElements,
      findSmallTouchTargets,
      findLowContrastElements,
    ]) {
      expect(find()).toEqual([]);
    }
  });
});

describe('contrast with opacity', () => {
  it('suggests a color that passes once the opacity is applied', () => {
    const issue = contrastOf('opacity:0.6;color:#777777');
    expect(issue?.contrastRatio).toBe(2.24);
    expect(issue?.suggestedColor).not.toBe('#767676');
    expect(contrastOf(`opacity:0.6;color:${issue?.suggestedColor}`)).toBeUndefined();
  });

  it('fades the background together with the text', () => {
    expect(contrastOf('opacity:0.5;background-color:#000000;color:#ffffff')).toMatchObject({
      foregroundColor: '#ffffff',
      backgroundColor: '#808080',
    });
  });

  it('says so when no text color can pass at this opacity', () => {
    expect(contrastOf('opacity:0.3;color:#000000')?.suggestedFix).toContain('Raise the opacity');
  });
});

describe('contrast of inactive controls', () => {
  it('skips text inside disabled buttons and disabled fieldsets', () => {
    document.body.innerHTML =
      '<button disabled><span style="color:#ddd">A</span></button>' +
      '<fieldset disabled><button style="color:#ddd">B</button><p id="p" style="color:#ddd">C</p></fieldset>';
    for (const el of document.querySelectorAll('span, button, p')) place(el, 100, 20);
    expect(findLowContrastElements().map((i) => i.selector)).toEqual(['#p']);
  });
});

describe('lone surrogates from a page', () => {
  it('cannot crash the SARIF and GitHub formatters', () => {
    expect(toSingleLine('a\ud800b\udc00c😀')).toBe('a\ufffdb\ufffdc😀');
    expect(safeReactSource({ componentName: 'C', fileName: `${'a'.repeat(511)}😀` })?.fileName).toBe('a'.repeat(511));
    const report = toTrustedReport({
      url: 'http://localhost/',
      timestamp: 1,
      viewport: { width: 375, height: 812 },
      clsTotal: 0,
      cls: [],
      sticky: [],
      stacking: [],
      overflow: [
        {
          type: 'overflow',
          selector: '#a',
          overflowPx: 5,
          direction: 'right',
          rect: { left: 0, right: 380, width: 380 },
          viewportWidth: 375,
          message: 'm',
          suggestedFix: 'f',
          reactSource: { componentName: 'A', fileName: 'src/\ud800.tsx', lineNumber: 1 },
        },
      ],
      totalIssues: 1,
    });
    expect(() => formatSarif(report)).not.toThrow();
    expect(() => formatGitHubAnnotations(report)).not.toThrow();
  });
});
