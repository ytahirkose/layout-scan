---
name: layout-scan
description: Diagnose and fix CSS geometry bugs (trapped z-index stacking contexts, broken position: sticky, mobile horizontal overflow, and CLS layout shifts) using layout-scan and layout-scan/playwright instead of guessing CSS overrides.
---

# `layout-scan` Skill

Use this skill whenever debugging or verifying UI layout bugs in web applications or Playwright test suites.

## When to Trigger

- A modal, tooltip, dropdown, or popover renders behind another element despite high `z-index`.
- A `position: sticky` header, sidebar, or bar fails to stick while scrolling.
- Mobile viewports (`375px`) exhibit unexpected horizontal scrolling.
- Cumulative Layout Shift (CLS) regressions appear during page load.
- Writing Playwright E2E regression guards for layout stability.

## Workflow

1. **Audit with `layout-scan` or `layout-scan/playwright`**:
   - In Playwright: call `await expectNoLayoutBugs(page)` (or `await auditPageLayout(page)` for non-throwing inspection).
   - In browser devtools / app dev mode: call `startLayoutScan()` or `formatForAgent(scanLayout())`.
2. **Apply root-cause fixes from `formatForAgent` output**:
   - **Trapped `z-index`**: Fix or remove the trapping ancestor's stacking-context trigger (`transform`, `opacity < 1`, `backdrop-filter`, `isolation: isolate`, `contain`, `will-change`, or low `z-index`), or portal the floating overlay to `document.body`.
   - **Broken `sticky`**: Replace ancestor `overflow: hidden` with `overflow: clip` (or remove `overflow`), add an explicit inset (`top: 0`), or ensure parent height exceeds sticky height.
   - **Horizontal overflow**: Constrain the reported overflowing element (`min-width: 0` on flex/grid children, `max-width: 100%`) rather than hiding overflow on `body`.
   - **CLS**: Reserve explicit dimensions (`aspect-ratio`, `width`/`height`, or `min-height`) above shifted elements.
3. **Re-run `expectNoLayoutBugs(page)`** across mobile and desktop viewports to confirm zero remaining issues.
