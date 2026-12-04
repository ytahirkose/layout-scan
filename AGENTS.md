# AGENTS.md — AI Coding Agent Guide for `layout-scan`

This package provides deterministic CSS geometry and layout-engine diagnostics so AI coding agents stop guessing CSS hacks (`z-[99999]`, `overflow-x: hidden` on `body`, arbitrary `!important` overrides).

## Core Rules for Agents

1. **Never guess CSS fixes blindly.** Before editing `z-index`, `overflow`, or `position: sticky`, inspect the root cause with `layout-scan` or `layout-scan/playwright`.
2. **Use `expectNoLayoutBugs(page)` in Playwright tests** to verify mobile (`375x812`) and desktop (`1280x800`) viewports after UI changes.
3. **Read `formatForAgent(report)` sections directly**:
   - `## TRAPPED Z-INDEX`: Look at `trapped by <selector> (<property>: <value>)`. Either remove/relocate that stacking-context trigger (`transform`, `opacity < 1`, `backdrop-filter`, `isolation: isolate`, `contain`, `will-change`, low `z-index`) OR portal the floating element to `document.body`. Raising the child's `z-index` inside a trapped context will NOT fix it.
   - `## BROKEN STICKY`: Look at `reason=` and `blocker:`.
     - `ancestor-overflow` with `overflow: hidden` -> replace with `overflow: clip` (if only clipping visuals) or remove `overflow` from the ancestor.
     - `missing-inset` -> add `top: 0` (or `bottom`/`left`/`right`).
     - `no-scroll-room` -> ensure parent height exceeds the sticky element's height (or remove `align-self: stretch`).
   - `## OVERFLOW`: Fix the specific overflowing element (`max-width: 100%`, `min-width: 0` on flex/grid children, or responsive wrapping). Do NOT slap `overflow-x: hidden` onto `html`/`body` as a band-aid unless intentional, because that breaks `position: sticky`.
   - `## CLS`: Reserve explicit dimensions (`aspect-ratio`, `width`/`height`, or `min-height` skeleton) on async content above the shifted element.

## Quick Verification Commands

```ts
// Browser / unit test
import { scanLayout, formatForAgent } from 'layout-scan';
console.log(formatForAgent(scanLayout()));

// Playwright E2E guard
import { expectNoLayoutBugs } from 'layout-scan/playwright';
await expectNoLayoutBugs(page, { maxCls: 0.1 });
```
