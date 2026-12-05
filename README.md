# layout-scan

> **The `react-scan` for CSS Geometry Nightmares — built for humans & AI coding agents.**

[![npm version](https://img.shields.io/npm/v/layout-scan.svg)](https://www.npmjs.com/package/layout-scan)
[![Live Demo](https://img.shields.io/badge/demo-live-0EA5E9.svg)](https://ytahirkose.github.io/layout-scan/)
[![zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](./tsconfig.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

**[Try the Live Interactive Demo →](https://ytahirkose.github.io/layout-scan/)**

```bash
npm i -D layout-scan
npx layout-scan check http://localhost:3000                 # Audit mobile & desktop via Playwright or local Chrome CDP
claude mcp add layout-scan -- npx -y layout-scan mcp      # Wire MCP server (audit_url + get_ci_guard)
```

```ts
import { startLayoutScan } from 'layout-scan';

if (process.env.NODE_ENV === 'development') startLayoutScan();
```

Zero-dependency CSS geometry & layout bug X-ray. Detects **Core Web Vitals CLS**, **mobile horizontal overflow**, **trapped `z-index` stacking contexts** (plus captured `position: fixed`), and **broken `position: sticky`** — with an isolated Shadow DOM HUD, React 19 `_debugStack` + React 18 `_debugSource` fiber attribution, 1-click Agent root-cause export, stdio MCP server, and Playwright CI assertions.

---

## Why `layout-scan`?

When a modal disappears behind a navbar, a sticky sidebar refuses to stick, or a mobile page develops a mystery 14px horizontal scrollbar, both humans and AI coding agents tend to guess (`z-[99999]`, `overflow-x: hidden` on `body`).

`layout-scan` computes the actual W3C CSS layout and stacking-context tree directly in the browser and pinpoints the **exact culprit element, CSS property, React component/file:line, and minimal 1-line fix**.

---

## Feature Matrix

| Bug Class | What `layout-scan` Detects | Root-Cause Output |
| :--- | :--- | :--- |
| **Trapped `z-index` & `fixed`** | All 15+ W3C stacking-context triggers (`transform`, `opacity < 1`, `filter`, `backdrop-filter`, `perspective`, `clip-path`, `mask`, `isolation: isolate`, `mix-blend-mode`, `contain`, `will-change`, flex/grid child + `z-index`, positioned + `z-index`, `fixed`/`sticky`); exempts `:modal`/`:popover-open` top-layer & root `#__next`/`#root`/`#app`/`[data-radix-portal]`/`[data-overlay-container]` `isolation: isolate`; always flags `position: fixed` captured by `transform`/`filter`/etc. | Exact trapping ancestor, triggering CSS property, full stacking chain, React 19 `_debugStack` / React 18 `_debugSource` `<Component> (file:line)` |
| **Broken `position: sticky`** | Ancestor `overflow: hidden`, non-scrolling `auto`/`scroll` containers on the active sticky axis, missing inset (`top`/`bottom`/`left`/`right` all `auto`), and axis-aware parent `no-scroll-room` (properly allows `overflow: clip` and genuinely scrollable `auto`/`scroll` containers) | Blocking ancestor selector + accurate `hidden` -> `clip` remediation |
| **Horizontal Overflow** | Visible elements exceeding viewport bounds (accounting for `window.scrollX`), excluding clipped ancestors and `<html style="overflow-x: hidden|clip">`, and deduplicating ancestor/descendant spam | Exact root culprit selector, `+Npx` overflow delta, direction (`left`/`right`/`both`), React source |
| **CLS Layout Shifts** | Real Chromium `PerformanceObserver({ type: 'layout-shift', buffered: true })` with CWV **max session window** scoring (1s gap / 5s max window), filtering `hadRecentInput: true` | Session CLS score, `dx`/`dy` vector arrows with ghost pre-shift outline, shifted selector, React source |

---

## Live CLI URL Audit (`layout-scan check`)

Audit any local dev server or staging URL directly from your terminal or CI without adding `layout-scan` to the app bundle:

```bash
npx layout-scan check http://localhost:3000
npx layout-scan check http://localhost:3000 --mobile --max-cls 0.05
npx layout-scan check https://example.com --desktop --json
```

- Automatically tries project-installed `playwright` / `playwright-core`, or launches local Chrome / Chromium / Edge headless via zero-dependency Node CDP (`fetch` + `WebSocket`).
- Audits `375x812` (mobile) and `1280x800` (desktop) by default, prints `formatForAgent(report)` (or `--json`), and exits `1` on layout regressions.

---

## Zero-Dependency MCP Server (`layout-scan mcp`)

Connect Claude Code, Cursor, or Codex directly via stdio JSON-RPC 2.0:

```bash
claude mcp add layout-scan -- npx -y layout-scan mcp
```

Exposes two MCP tools:
- `audit_url`: Audits a URL at mobile/desktop/both viewports and returns structured root-cause diagnostics.
- `get_ci_guard`: Returns a tailored Playwright `expectNoLayoutBugs` CI test, dev HUD snippet, or agent prompt.

---

## Interactive Shadow DOM HUD & Playground

`startLayoutScan()` mounts an isolated Shadow DOM HUD (`data-layout-scan-ignore="true"`) featuring:
- Live **Overflow**, **Sticky**, **Z-Index**, and **CLS** badges (`WeakMap`-cached single-pass DOM scans + rAF-throttled CLS updates)
- `WeakRef<Element>` target locking + passive `scroll` (`capture: true`) & `rAF` highlight repositioning
- Upgraded CLS visualization: SVG `<marker>` arrowheads, dashed ghost `previousRect` outlines, and `dx`/`dy` badges
- **Z-Index Inspect**: live hover crosshair preview, `Escape` cancel, and dual-highlight SVG connector (trapped element in purple -> trapping ancestor in amber)
- **Minimize-to-pill** + `Alt+Shift+L` keyboard toggle
- **Copy for Agent** with `navigator.clipboard` + `execCommand('copy')` fallback

Try the interactive **"CSS Nightmare Playground"** locally by serving the repo and opening `demo/index.html`.

---

## 1-Click Copy for Claude / Cursor / Codex

```text
[layout-scan] https://localhost:3000/pricing — 4 issue(s) (CLS: 0.142, Overflow: 1, Sticky: 1, Stacking: 1) | viewport 375x812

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
- [HIGH] #plan-popover (z-index: 9999) | trapped by #feature-card (transform: translateY(0px), z-index: auto)
  fix: Portal this fixed element to document.body, or remove transform: translateY(0px) from #feature-card (which captures fixed positioning).
```

---

## Playwright / Puppeteer CI Guard

Fail CI automatically on CSS layout regressions — **zero target-app bundle required**:

```ts
import { test } from '@playwright/test';
import { expectNoLayoutBugs } from 'layout-scan/playwright';

test('checkout page has zero CSS layout bugs on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('http://localhost:3000/checkout', { waitUntil: 'networkidle' });

  await expectNoLayoutBugs(page, {
    maxCls: 0.1,
    waitForClsMs: 250,
    failOn: { overflow: true, sticky: true, stacking: true, cls: true },
  });
});
```

Use `auditPageLayout(page, options)` to inspect the raw `LayoutReport` without throwing.

---

## shadcn v4 Registry Block (`<LayoutScanDev />`)

Install via [`registry/layout-scan-dev.json`](./registry/layout-scan-dev.json) or copy into Next.js / React (`'use client'`):

```tsx
import { LayoutScanDev } from '@/components/layout-scan-dev';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html>
      <body>
        {children}
        <LayoutScanDev />
      </body>
    </html>
  );
}
```

---

## All CLI Commands & Flags

```bash
npx layout-scan check <url> [--mobile] [--desktop] [--max-cls 0.1] [--wait-cls 250] [--json]
npx layout-scan mcp             # Start stdio MCP server
npx layout-scan --snippet       # Print 1-line dev setup
npx layout-scan --ci            # Print Playwright CI guard template
npx layout-scan --agent-prompt  # Print AI coding agent instructions
npx layout-scan --bookmarklet   # Print single-line browser bookmarklet URL
npx layout-scan --version       # Print version
npx layout-scan --help          # Show all CLI flags
```

---

## API Reference

- `scanLayout(options?)`: Synchronous single-pass audit returning a `LayoutReport`.
- `startLayoutScan(options?)`: Mounts Shadow DOM HUD, observes CLS, watches resize, returns cleanup `() => void`.
- `stopLayoutScan()`: Tears down active HUD and observers.
- `diagnoseStackingContext(el)`: Traces an element's stacking-context ancestor chain and `trappedBy` culprit.
- `findTrappedZIndexElements(root?, maxDepth?, minZIndexThreshold?)`: Default `minZIndexThreshold = 50`; always checks `position: fixed` captures.
- `findBrokenSticky(root?, maxDepth?)`
- `findOverflowElements(root?, tolerance?, maxDepth?)`
- `observeLayoutShifts(onShift)` / `computeClsScore(entries)`
- `extractReactSource(el)`: React 19 `_debugStack` + React 18 `_debugSource`.
- `formatForAgent(report)`
- `layout-scan/playwright`: `auditPageLayout(page, options?)`, `expectNoLayoutBugs(page, options?)`

`layout-scan` is **100% SSR-safe** — importing or calling `scanLayout()` / `startLayoutScan()` in Node/Next.js/Remix SSR environments safely no-ops without throwing.

---

## License

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
