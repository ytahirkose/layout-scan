# AGENTS.md — AI Coding Agent Guide for `layout-scan`

This package provides deterministic CSS geometry and layout-engine diagnostics so AI coding agents stop guessing CSS hacks (`z-[99999]`, `overflow-x: hidden` on `body`, arbitrary `!important` overrides).

## Core Rules for Agents

1. **Never guess CSS fixes blindly.** Before editing `z-index`, `overflow`, or `position: sticky`, inspect the root cause with `npx layout-scan check <url>`, `layout-scan` MCP (`audit_url`), or `layout-scan/playwright`.
2. **Use `expectNoLayoutBugs(page)` in Playwright tests** to verify mobile (`375x812`) and desktop (`1280x800`) viewports after UI changes.
3. **Read `formatForAgent(report)` sections directly**:
   - `## TRAPPED Z-INDEX`: Look at `trapped by <selector> (<property>: <value>)`. Either remove/relocate that stacking-context trigger (`transform`, `opacity < 1`, `backdrop-filter`, `isolation: isolate`, `contain`, `will-change`, low `z-index`) OR portal the floating element to `document.body`. Raising the child's `z-index` inside a trapped context will NOT fix it. Native `:modal` / `:popover-open` top-layer elements and `#__next` / `#root` / `#app` / `[data-radix-portal]` / `[data-overlay-container]` `isolation: isolate` wrappers are already exempted.
   - `## BROKEN STICKY`: Look at `reason=` and `blocker:`.
     - `ancestor-overflow` with `overflow: hidden` -> replace with `overflow: clip` (CSS `overflow: clip` does NOT break `position: sticky`) or remove `overflow` from the ancestor.
     - `missing-inset` -> add `top: 0` (or `bottom`/`left`/`right`).
     - `no-scroll-room` -> ensure parent size exceeds the sticky element along the active sticky axis (or remove `align-self: stretch`).
   - `## OVERFLOW`: Fix the specific overflowing element (`max-width: 100%`, `min-width: 0` on flex/grid children, or responsive wrapping). Do NOT slap `overflow-x: hidden` onto `html`/`body` as a band-aid, because that breaks `position: sticky`.
   - `## CLS`: Reserve explicit dimensions (`aspect-ratio`, `width`/`height`, or `min-height` skeleton) on async content above the shifted element.

## Quick Verification Commands

```bash
# Audit any live dev URL from terminal (optionally emitting PR Markdown + annotated PNG)
npx layout-scan check http://localhost:3000
npx layout-scan check http://localhost:3000 --pr-comment --screenshot layout-report.png

# Wire MCP server for Claude Code
claude mcp add layout-scan -- npx -y layout-scan mcp
```

```ts
// Browser / unit test
import { scanLayout, formatForAgent, formatGitHubPrComment } from 'layout-scan';
const report = scanLayout();
console.log(formatForAgent(report));

// Playwright E2E guard & annotated screenshot
import { expectNoLayoutBugs, captureAnnotatedScreenshot } from 'layout-scan/playwright';
const pwReport = await expectNoLayoutBugs(page, { maxCls: 0.1 });
await captureAnnotatedScreenshot(page, pwReport, 'layout-report.png');
```
