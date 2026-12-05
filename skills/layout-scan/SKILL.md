---
name: layout-scan
description: Diagnose and fix CSS geometry bugs (trapped z-index stacking contexts, captured position: fixed, broken position: sticky, mobile horizontal overflow, and CLS layout shifts) using layout-scan CLI/MCP and layout-scan/playwright instead of guessing CSS overrides.
---

# `layout-scan` Skill

Use this skill whenever debugging or verifying UI layout bugs in web applications or Playwright test suites.

## When to Trigger

- A modal, tooltip, dropdown, or popover renders behind another element despite high `z-index`, or a `position: fixed` drawer scrolls with a transformed card.
- A `position: sticky` header, sidebar, or bar fails to stick while scrolling.
- Mobile viewports (`375px`) exhibit unexpected horizontal scrolling.
- Cumulative Layout Shift (CLS) regressions appear during page load.
- Writing Playwright E2E regression guards or auditing a localhost URL via CLI/MCP.

## Workflow

1. **Audit with CLI, MCP, or Playwright**:
   - CLI: `npx layout-scan check http://localhost:3000` (or add `--pr-comment --screenshot layout-report.png` for PR review output).
   - MCP: invoke `audit_url` tool (`layout-scan mcp`).
   - Playwright: call `await expectNoLayoutBugs(page)` (or `await auditPageLayout(page)` + `await captureAnnotatedScreenshot(page, report, 'layout-report.png')` + `formatGitHubPrComment(report)`).
   - In browser devtools / app dev mode: call `startLayoutScan()` or `formatForAgent(scanLayout())`.
2. **Apply root-cause fixes from `formatForAgent` output**:
   - **Trapped `z-index` / captured `fixed`**: Fix or remove the trapping ancestor's stacking-context trigger (`transform`, `opacity < 1`, `backdrop-filter`, `isolation: isolate`, `contain`, `will-change`, or low `z-index`), or portal the floating overlay to `document.body`.
   - **Broken `sticky`**: Replace ancestor `overflow: hidden` with `overflow: clip` (which preserves `sticky`), add an explicit inset (`top: 0`), or ensure parent size exceeds sticky size along the active axis.
   - **Horizontal overflow**: Constrain the reported overflowing element (`min-width: 0` on flex/grid children, `max-width: 100%`) rather than hiding overflow on `body`.
   - **CLS**: Reserve explicit dimensions (`aspect-ratio`, `width`/`height`, or `min-height`) above shifted elements.
3. **Re-run `npx layout-scan check` or `expectNoLayoutBugs(page)`** across mobile and desktop viewports to confirm zero remaining issues.
