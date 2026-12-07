# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.0] - 2026-12-07

### Added
- **Report Regression Diffing (`src/core/diff.ts`)**: Exported `diffLayoutReports(baseline, current, options?)`, `formatDiffForAgent(diff)`, and `LayoutReportDiff` (plus `DiffCategoryResult` and `DiffLayoutReportsOptions`) with stable issue fingerprints across overflow, sticky, and stacking categories, `clsDelta`, `clsRegressed`, `addedCount`, `resolvedCount`, and `hasRegressions`.
- **SARIF 2.1.0 GitHub Code Scanning Export (`src/core/sarif.ts`)**: Exported `formatSarif(reports, options?)` and `SarifLog` conforming to SARIF 2.1.0 (`runs[0].tool.driver` rules `layout-scan/overflow`, `layout-scan/broken-sticky`, `layout-scan/trapped-z-index`, `layout-scan/cls`, React source `physicalLocation` / `logicalLocations` when present or URL fallback, and structured `properties`).
- **CLI `--format` Flag (`layout-scan check`)**: Added `--format <agent|json|pr-comment|sarif>` (including `--format sarif`) cleanly alongside existing `--json` and `--pr-comment` flags and updated `--help` output.

## [1.1.0] - 2026-12-05

### Added
- **GitHub PR Markdown Comment Formatter (`formatGitHubPrComment`)**: Exported from both `layout-scan` and `layout-scan/playwright` (with `GitHubPrCommentOptions`). Generates pass/fail PR status headers, multi-viewport summary tables (`Viewport`, `CLS`, `Overflow`, `Sticky`, `Stacking`, `Status`), optional `![Layout Scan](screenshotUrl)` embeds, and collapsible `<details>` containing `formatForAgent(...)` CSS fixes.
- **Annotated Screenshot Capture (`captureAnnotatedScreenshot`)**: Exported from `layout-scan/playwright` (and extends `PageLike` with optional `screenshot`). Injects numbered (`#1`, `#2`, ...) color-coded overlays for overflow offenders (`#ef4444`), sticky blockers (`#f59e0b`), and stacking traps (`#8b5cf6`), calls `page.screenshot(...)`, and cleans up the overlay afterward (`cleanup !== false`).
- **CLI PR & Screenshot Flags (`layout-scan check`)**: Added `--pr-comment` and `--screenshot <path>` flags to `layout-scan check <url>` (supporting both Playwright and zero-dependency Chrome CDP `Page.captureScreenshot`) plus updated `--help` and `--ci` snippets.
- **Interactive Playground PR Preview (`demo/index.html`)**: Added a **Preview GitHub PR Comment** button and rendered/raw copyable Markdown preview modal driven by live scan reports.

## [1.0.0] - 2026-12-05

### Added
- **Unique Sibling Selector Disambiguation (`getSelectorPath`)**: Appends `:nth-of-type(N)` whenever sibling elements share the same tag and first two class names (e.g. `section.arena:nth-of-type(1)`..`section.arena:nth-of-type(4)`), ensuring `formatForAgent(report)` never emits ambiguous identical selectors.
- **Documentation & Live Playground**: Added [`docs/GUIDE.md`](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md), slimmed `README.md`, and upgraded `demo/index.html` with `v1.0.0` homepage (`https://ytahirkose.github.io/layout-scan/`).

### Fixed
- **Playground Scenario 1/3/4 Polish (`demo/index.html`)**: Isolated Scenario 3's overflowing table from Scenario 1/2/4 via `min-width: 0; overflow-x: clip`, positioned Scenario 1's `z-index: 9999` popover directly over `#sibling-navbar` (`right: -120px`) to visibly demonstrate stacking traps, placed an inline **Inject Async Banner (CLS)** trigger + `650ms` delay inside Scenario 4 to clear Chromium's 500ms `hadRecentInput` window for real `> 0.1` CLS shifts, and added `padding-bottom: 150px` on `.shell` so the HUD never obscures content.

## [0.2.0] - 2026-12-05

### Added
- **Live URL CLI Auditor (`layout-scan check <url>`)**: Audits `--mobile` (`375x812`), `--desktop` (`1280x800`), or both via dynamically loaded `playwright` / `playwright-core`, falling back to zero-dependency local Chrome/Chromium/Edge headless over Node CDP (`fetch` + native `WebSocket`), with `--max-cls`, `--wait-cls`, `--json`, and non-zero exit on failures.
- **Zero-Dependency Stdio MCP Server (`layout-scan mcp`)**: Implements JSON-RPC 2.0 (`initialize`, `ping`, `tools/list`, `tools/call`) exposing `audit_url` and `get_ci_guard` tools for Claude Code, Cursor, and Codex.
- **`--bookmarklet` CLI Flag**: Outputs a single-line `javascript:` bookmarklet to toggle the `layout-scan` HUD on any page.
- **React 19 `_debugStack` Source Extraction**: Parses React 19 `_debugStack?.stack` frames first (skipping React internal frames), falling back to React 18 `_debugSource`.
- **Single Shared Browser Evaluator (`src/core/page-audit.ts` & `src/core/engine.ts`)**: Eliminates detector duplication between in-browser scans, `layout-scan/playwright`, and CDP `Runtime.evaluate`, with `CSS.escape` support for Tailwind selectors (`md:w-1/2`).
- **Core Web Vitals Session-Window CLS Scoring (`computeClsScore`)**: Computes max session window CLS (1s gap / 5s max session window) in both `scanLayout` / `startLayoutScan` and `auditPageLayout`.
- **HUD Enhancements**: `WeakRef<Element>` target locking, passive `scroll` (`capture: true`) + `rAF` highlight repositioning, SVG `<marker>` arrowheads + dashed ghost `previousRect` outlines + `dx`/`dy` badges for CLS, Z-Index Inspect live hover crosshair preview + `Escape` cancel + dual-highlight SVG connector (purple target -> amber trap), `Alt+Shift+L` minimize-to-pill toggle, and `document.execCommand('copy')` fallback.
- **Ecosystem Assets**: Added `registry/layout-scan-dev.json` (shadcn v4 registry block), `demo/index.html` ("CSS Nightmare Playground"), `llms-full.txt`, and expanded `llms.txt` + `README.md`.
- **Build & Packaging**: Normalized `package.json` `bin` (`"dist/cli.cjs"`), added `"./llms.txt"` and `"./package.json"` exports, injected `__LAYOUT_SCAN_VERSION__` via `tsup` `define`, and enabled `sourcemap: true`.

### Fixed
- **Real Chromium CLS in Playwright (`src/core/page-audit.ts`)**: Replaced `performance.getEntriesByType('layout-shift')` (which returns `[]` in real Chrome) with an async `PerformanceObserver({ type: 'layout-shift', buffered: true })` promise awaiting double `requestAnimationFrame` + `waitForClsMs` + `takeRecords()`.
- **CLI Symlink Execution (`src/cli.ts`)**: Fixed `isDirectCliExecution` using `require.main === module` and `fs.realpathSync(process.argv[1])` so `npx layout-scan` / `.bin/layout-scan` symlinks execute properly.
- **Broken `position: sticky` False Positives**: Removed `'clip'` from `BLOCKING_OVERFLOW_VALUES`, stopped falsely flagging intentional `overflow: auto|scroll` containers that actually scroll along the sticky axis, checked `hidden` before coerced `auto`, and made `no-scroll-room` sticky-axis aware (`left`/`right` vs `top`/`bottom`).
- **Stacking-Context False Positives**: Exempted CSS Top-Layer elements (`:modal`, `:popover-open`), exempted `#__next` / `#root` / `#app` / `[data-radix-portal]` / `[data-overlay-container]` when only `isolation: isolate` is set, raised default `minZIndexThreshold` from `10` to `50`, and always report `position: fixed` captured by `transform`/`filter`/`backdrop-filter`/`perspective`/`contain`/`will-change` as `severity: 'high'`.
- **Overflow False Positives & Spam**: Accounted for `window.scrollX` when checking left/right overflow, checked `<html>` (`document.documentElement`) for `overflow-x: hidden|clip`, and deduplicated ancestor/descendant overflow spam.
- **Single-Pass `scanLayout` Performance**: Reuses per-scan `WeakMap` style/rect caches and rAF-throttles live CLS updates.

## [0.1.0] - 2026-12-05

### Added
- Full W3C CSS stacking-context analyzer (`getStackingContextReason`, `diagnoseStackingContext`, `findTrappedZIndexElements`) covering 15+ CSS triggers (`transform`, `opacity < 1`, `filter`, `backdrop-filter`, `perspective`, `clip-path`, `mask`, `isolation: isolate`, `mix-blend-mode`, `contain`, `will-change`, flex/grid child + `z-index`, positioned + `z-index`, `fixed`/`sticky`, `container-type`).
- React fiber source extraction (`extractReactSource`) for component names and `_debugSource` file/line locations.
- Broken `position: sticky` detector (`findBrokenSticky`) catching ancestor `overflow` blockers (`hidden`, `clip`, `auto`, `scroll`), missing inset properties, and zero scroll-room containers.
- Mobile horizontal overflow detector (`findOverflowElements`) with clipped-ancestor exclusion to avoid false positives.
- Cumulative Layout Shift (CLS) tracker (`observeLayoutShifts`) using `PerformanceObserver('layout-shift')` with `hadRecentInput` filtering and `dx`/`dy` vector data.
- Isolated Shadow DOM HUD (`startLayoutScan` / `stopLayoutScan`) with click-to-inspect `z-index` trap diagnostics, highlight overlays, and 1-click Copy for Agent.
- Agent-friendly structured diagnostic formatter (`formatForAgent`).
- Self-contained Playwright/Puppeteer CI guard (`layout-scan/playwright`: `auditPageLayout`, `expectNoLayoutBugs`).
- Zero-dependency CLI (`layout-scan --ci`, `--snippet`, `--agent-prompt`).
