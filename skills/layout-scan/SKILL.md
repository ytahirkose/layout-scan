---
name: layout-scan
description: Diagnose and fix CSS geometry bugs (trapped z-index stacking contexts, captured position: fixed, broken position: sticky, mobile horizontal overflow, CLS layout shifts, undersized WCAG 2.2 touch targets, and low color contrast) using layout-scan CLI/MCP (including token-efficient get_layout_snapshot) and layout-scan/playwright instead of guessing CSS overrides.
---

# `layout-scan` Skill

Use this skill whenever debugging or verifying UI layout and visual accessibility bugs in web applications or Playwright test suites.

## When to Trigger

- A modal, tooltip, dropdown, or popover renders behind another element despite high `z-index`, or a `position: fixed` drawer scrolls with a transformed card.
- A `position: sticky` header, sidebar, or bar fails to stick while scrolling.
- Mobile viewports (`375px`) exhibit unexpected horizontal scrolling.
- Cumulative Layout Shift (CLS) regressions appear during page load.
- Auditing interactive touch target sizes (`< 24px` / `< 44px`), crowding, or WCAG AA color contrast ratios (`< 4.5:1` / `< 3:1`).
- Writing Playwright E2E regression guards or auditing a localhost URL via CLI/MCP.

## Workflow

1. **Audit with CLI, MCP, or Playwright**:
   - CLI: `npx layout-scan check http://localhost:3000` (add `--check-a11y` to fail on touch-target/contrast findings, `--viewport 390x844` for a specific device, `--ignore "#chat-widget"` for third-party UI, `--baseline .layout-baseline.json` to see only NEW findings, `--pr-comment --screenshot layout-report.png` for PR review output, `--format sarif` for Code Scanning, or `--format github` for Actions annotations).
   - MCP (token-efficient): invoke `get_layout_snapshot` (`format: 'text' | 'json'`, `maxPerCategory: 5`, `includeRects: false`).
   - MCP (full report): invoke `audit_url` tool (`layout-scan mcp --allowed-hosts localhost:3000,127.0.0.1:3000`; the whole headless browser — frames, workers, WebSockets, redirects — is limited to those hosts; `host:port` entries are allowed). Results include `structuredContent` (`passed`, per-viewport `counts`); add `screenshot: true` only when a picture is needed.
   - Exit codes: `0` pass, `1` findings, `2` the audit could not run (e.g. HTTP 404 page; `--allow-http-errors` to audit it anyway).
   - Playwright: call `await expectNoLayoutBugs(page)` (or opt into a11y gating via `failOn: { touchTargets: true, contrast: true }`), `await auditPageLayout(page)` + `formatAgentSnapshot(report)`, or `await captureAnnotatedScreenshot(page, report, 'layout-report.png')`.
   - In browser devtools / app dev mode: call `startLayoutScan()`, `formatAgentSnapshot(scanLayout())`, or `formatForAgent(scanLayout())`.
2. **Apply root-cause fixes from diagnostic output**:
   - **Trapped `z-index` / captured `fixed`**: Fix or remove the trapping ancestor's stacking-context trigger (`transform`, `opacity < 1`, `backdrop-filter`, `isolation: isolate`, `contain`, `will-change`, or low `z-index`), or portal the floating overlay to `document.body`.
   - **Broken `sticky`**: Replace ancestor `overflow: hidden` with `overflow: clip` (which preserves `sticky`), add an explicit inset (`top: 0`), or ensure parent size exceeds sticky size along the active axis.
   - **Horizontal overflow**: Constrain the reported overflowing element (`min-width: 0` on flex/grid children, `max-width: 100%`) rather than hiding overflow on `body`. For `content` findings (text sticks out of a box that fits) use `overflow-wrap: anywhere` or `overflow-x: auto` on `pre`/`code`/`table`.
   - **CLS**: Reserve explicit dimensions (`aspect-ratio`, `width`/`height`, or `min-height`) above shifted elements.
   - **Touch targets**: Increase hit area (`min-width`/`min-height` or padding) to `>= 24px` (WCAG 2.2 AA) / `>= 44px` (mobile/tablet default) and add spacing so each undersized target's 24px circle clears its neighbors.
   - **Color contrast**: Update text `color` to the emitted deterministic `suggestedColor` hex value.
   - **Baseline output**: fix only the `+N new` findings your change introduced; never regenerate the baseline (`--update-baseline`) to silence them unless the user asks.
3. **Re-run `npx layout-scan check` (with `--check-a11y` if applicable) or `expectNoLayoutBugs(page)`** across mobile and desktop viewports to confirm zero remaining issues.
