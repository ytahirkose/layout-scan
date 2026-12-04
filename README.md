# layout-scan

> **The `react-scan` for CSS Geometry Nightmares — built for humans & AI coding agents.**

Zero-dependency CSS geometry & layout bug X-ray. Detects **CLS layout shifts**, **mobile horizontal overflow**, **trapped `z-index` stacking contexts**, and **broken `position: sticky`** elements in real time — with an isolated Shadow DOM HUD, React fiber component attribution, 1-click Agent root-cause export, and Playwright CI assertions.

---

## Why `layout-scan`?

When a modal disappears behind a navbar, a sticky sidebar refuses to stick, or a mobile page develops a mystery 14px horizontal scrollbar, both humans and AI coding agents tend to guess (`z-[99999]`, `overflow-x: hidden` on `body`).

`layout-scan` computes the actual W3C CSS layout and stacking-context tree in the browser and pinpoints the **exact culprit element, CSS property, React component, and 1-line fix**.

---

## Feature Matrix

| Bug Class | What `layout-scan` Detects | Root-Cause Output |
| :--- | :--- | :--- |
| **Trapped `z-index`** | All 15+ W3C stacking-context triggers (`transform`, `opacity < 1`, `filter`, `backdrop-filter`, `perspective`, `clip-path`, `mask`, `isolation: isolate`, `mix-blend-mode`, `contain`, `will-change`, flex/grid child + `z-index`, positioned + `z-index`, `fixed`/`sticky`) | Exact trapping ancestor, triggering CSS property, full stacking chain, React `<Component> (file:line)` |
| **Broken `position: sticky`** | Ancestor `overflow` blockers (`hidden`, `clip`, `auto`, `scroll`), missing inset (`top`/`bottom`/`left`/`right` all `auto`), and zero scroll-room containers | Blocking ancestor selector + accurate `hidden` vs `clip` vs `auto/scroll` remediation |
| **Horizontal Overflow** | Visible elements exceeding viewport `left`/`right` bounds while excluding descendants visually clipped by `overflow-x: hidden\|clip\|auto\|scroll` | Exact culprit selector, `+Npx` overflow delta, direction (`left`/`right`/`both`), React source |
| **CLS Layout Shifts** | `PerformanceObserver('layout-shift')` entries (filtering `hadRecentInput: true`) with SVG shift vector arrows in the HUD | CLS score, `dx`/`dy` displacement vector, shifted element selector, React source |

---

## 1-Line Browser / React Setup

```bash
npm install -D layout-scan
```

```ts
import { startLayoutScan } from 'layout-scan';

if (process.env.NODE_ENV === 'development') {
  startLayoutScan();
}
```

Or run a single synchronous audit:

```ts
import { scanLayout, formatForAgent } from 'layout-scan';

const report = scanLayout();
console.log(formatForAgent(report));
```

`layout-scan` is **100% SSR-safe** — importing or calling `scanLayout()` / `startLayoutScan()` in Node/Next.js/Remix SSR environments safely no-ops without throwing.

---

## Interactive Shadow DOM HUD

`startLayoutScan()` mounts an isolated Shadow DOM HUD (`data-layout-scan-ignore="true"`) with:
- Live issue badges (**Overflow**, **Sticky**, **Z-Index**, **CLS**)
- Non-blocking highlight boxes & CLS shift vector arrows
- **Z-Index Inspect** mode — click any element on the page to trace its full ancestor stacking-context chain
- **Copy for Agent** — 1-click structured root-cause export for Claude Code, Cursor, or Codex

---

## 1-Click Copy for Claude / Cursor / Codex

```text
[layout-scan] https://localhost:3000/pricing — 3 issue(s) (CLS: 0.142, Overflow: 1, Sticky: 1, Stacking: 1) | viewport 375x812

## CLS
- score=0.1420 at 640ms | #hero-cta [dx=0px, dy=72px] | React: <HeroCta> (src/components/Hero.tsx:19)
  fix: Reserve explicit width/height or min-height above #hero-cta before content/images load.

## OVERFLOW
- #pricing-table | +48px (right, rect.right=423 > 375) | React: <PricingTable> (src/components/PricingTable.tsx:42)
  fix: Constrain width (max-width: 100%, min-width: 0 on flex/grid item) or fix horizontal offset on #pricing-table.

## BROKEN STICKY
- #toc-sidebar | reason=ancestor-overflow | blocker: #app-shell (overflow: hidden)
  fix: Replace overflow: hidden with overflow: clip (if only clipping visuals) or remove overflow from #app-shell.

## TRAPPED Z-INDEX
- #plan-popover (z-index: 9999) | trapped by #feature-card (transform: translateY(0px), z-index: auto)
  fix: Move/remove transform: translateY(0px) on #feature-card or portal this z-index: 9999 element outside #feature-card.
```

---

## Playwright / Puppeteer CI Guard

Fail CI automatically when any layout regression is introduced — **zero target-app bundle required**:

```ts
import { test } from '@playwright/test';
import { expectNoLayoutBugs } from 'layout-scan/playwright';

test('checkout page has zero CSS layout bugs on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('http://localhost:3000/checkout', { waitUntil: 'networkidle' });

  await expectNoLayoutBugs(page, {
    maxCls: 0.1,
    failOn: {
      overflow: true,
      sticky: true,
      stacking: true,
      cls: true,
    },
  });
});
```

Need the raw report object in tests without throwing? Use `auditPageLayout(page, options)`.

---

## CLI

```bash
npx layout-scan --snippet       # Print 1-line dev setup
npx layout-scan --ci            # Print Playwright CI guard template
npx layout-scan --agent-prompt  # Print AI coding agent instructions
npx layout-scan --help          # Show all CLI flags
```

---

## API Reference

- `scanLayout(options?)`: Synchronous single-pass audit returning a `LayoutReport`.
- `startLayoutScan(options?)`: Mounts Shadow DOM HUD, observes CLS, watches resize, returns cleanup `() => void`.
- `stopLayoutScan()`: Tears down active HUD and observers.
- `diagnoseStackingContext(el)`: Traces an element's stacking-context ancestor chain and `trappedBy` culprit.
- `findTrappedZIndexElements(root?, maxDepth?, minZIndexThreshold?)`
- `findBrokenSticky(root?, maxDepth?)`
- `findOverflowElements(root?, tolerance?, maxDepth?)`
- `observeLayoutShifts(onShift)`
- `extractReactSource(el)`
- `formatForAgent(report)`
- `layout-scan/playwright`: `auditPageLayout(page, options?)`, `expectNoLayoutBugs(page, options?)`

---

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
