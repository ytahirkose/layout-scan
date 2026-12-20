# layout-scan

Zero-dependency CSS geometry, CLS, stacking-context, sticky, overflow, WCAG touch-target, and color-contrast X-ray — with token-efficient AI agent snapshots, MCP server, CLI URL checker, SARIF 2.1.0 export, and Playwright CI assertions.

[![npm version](https://img.shields.io/npm/v/layout-scan.svg)](https://www.npmjs.com/package/layout-scan)
[![Live Demo](https://img.shields.io/badge/demo-live-0EA5E9.svg)](https://ytahirkose.github.io/layout-scan/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](https://github.com/ytahirkose/layout-scan/blob/main/package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](https://github.com/ytahirkose/layout-scan/blob/main/tsconfig.json)
[![MIT License](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/ytahirkose/layout-scan/blob/main/LICENSE)

**[Live Demo →](https://ytahirkose.github.io/layout-scan/)** · **[Full Guide & GitHub PR CI Setup →](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md)** · **[Security Policy →](https://github.com/ytahirkose/layout-scan/blob/main/SECURITY.md)**

## Install

```bash
npm i -D layout-scan
npx layout-scan check http://localhost:3000 --check-a11y --pr-comment --screenshot layout.png
claude mcp add layout-scan -- npx -y layout-scan mcp --allowed-hosts localhost,127.0.0.1
```

## Quick Start

```ts
import { formatAgentSnapshot, scanLayout, startLayoutScan } from 'layout-scan';

// Live Shadow DOM HUD during development
if (process.env.NODE_ENV === 'development') startLayoutScan();

// Token-efficient summary for AI agents (LLM context budgets)
const snapshot = formatAgentSnapshot(scanLayout(), { format: 'text', maxPerCategory: 5 });
console.log(snapshot);
```

In Playwright CI (zero app bundle changes needed):

```ts
import {
  auditPageLayout,
  captureAnnotatedScreenshot,
  expectNoLayoutBugs,
  formatGitHubPrComment,
  isLayoutReportFailing,
} from 'layout-scan/playwright';

// auditPageLayout never throws; thresholds apply in isLayoutReportFailing / expectNoLayoutBugs.
// failOn.touchTargets and failOn.contrast default to false for backwards compatibility.
const report = await auditPageLayout(page, { waitForClsMs: 250 });
if (isLayoutReportFailing(report, { maxCls: 0.1, failOn: { touchTargets: true, contrast: true } })) {
  await captureAnnotatedScreenshot(page, report, 'layout-report.png');
}
const markdown = formatGitHubPrComment(report, { maxCls: 0.1, screenshotArtifactName: 'layout-report.png' });
await expectNoLayoutBugs(page, {
  maxCls: 0.1,
  waitForClsMs: 250,
  failOn: { touchTargets: true, contrast: true },
});
```

---

## Comparison

| Capability | `layout-scan` | `@playwright/mcp` | `axe-core` | Lighthouse |
| --- | :---: | :---: | :---: | :---: |
| Runtime dependencies | **0** | Multiple | 0 | Heavy |
| Trapped `z-index` / captured `fixed` root-cause | ✅ (15+ W3C rules) | ❌ | ❌ | ❌ |
| Broken `position: sticky` (`hidden` vs `clip`) | ✅ | ❌ | ❌ | ❌ |
| Mobile horizontal overflow + `scrollX` accuracy | ✅ | ❌ | ❌ | Partial |
| Live CLS ghost arrows + React 19/18 file:line | ✅ | ❌ | ❌ | Score/nodes |
| Touch targets (`<24px`/`<44px`) & crowding | ✅ (WCAG 2.2) | ❌ | ✅ | ✅ |
| Color contrast + deterministic hex fix | ✅ (alpha-composited) | ❌ | ✅ | ✅ |
| Token-efficient MCP snapshot tool | ✅ (`get_layout_snapshot`) | Accessibility tree | ❌ | ❌ |
| SARIF 2.1.0 + PR comment + annotated PNG | ✅ | ❌ | Via wrappers | JSON/HTML |

---

## Highlights

- **Trapped `z-index` & Captured `fixed`**: Checks all 15+ W3C stacking-context triggers, exempts `:modal`/`:popover-open` & root `isolation: isolate`, distinguishes latent vs. active traps, and flags `position: fixed` captured by `transform`/`filter`.
- **Broken `position: sticky`**: Flags `overflow: hidden`, non-scrolling `auto`/`scroll`, missing insets, and `no-scroll-room` while respecting `overflow: clip`.
- **Horizontal Overflow & CWV CLS**: Finds `+Npx` overflowing culprits (`window.scrollX`-aware, `position: fixed` aware) and Core Web Vitals session-window CLS with `dx`/`dy` ghost overlays.
- **WCAG 2.2 Touch Targets & Color Contrast (opt-in CI gate)**: `findSmallTouchTargets` checks interactive hit areas (`< 24px` error + crowding detection, `< 44px` mobile/tablet warning); `findLowContrastElements` alpha-composites ancestor backgrounds (supporting `rgb`/`rgba`/modern `rgb(r g b / a)`/hex/`transparent`/CSS named colors) and emits a deterministic compliant `suggestedColor` hex fix. Enable CI failure via `--check-a11y` or `failOn: { touchTargets: true, contrast: true }`.
- **Token-Efficient Agent Snapshots & MCP Server**: `formatAgentSnapshot(report, { format: 'text' | 'json', maxPerCategory, includeRects })` and MCP tool `get_layout_snapshot` (sharing `--allow-file-urls` / `--allowed-hosts` guards with `audit_url`).
- **GitHub PR Comments, Regression Diffing & SARIF 2.1.0**: Safe Markdown PR tables, fingerprint-based diffs (`diffLayoutReports`), and GitHub Code Scanning SARIF 2.1.0 logs with 6 rules.

---

## API Overview

| Export / Command | Target | Purpose |
| --- | --- | --- |
| `startLayoutScan()` / `scanLayout()` | `layout-scan` | Mount live Shadow DOM HUD or run synchronous SSR-safe audit |
| `diagnoseStackingContext(el)` | `layout-scan` | Trace trapping ancestor, CSS trigger, and full stacking chain |
| `findSmallTouchTargets` / `findLowContrastElements` | `layout-scan` | Standalone WCAG 2.2 touch-target & color-contrast detectors |
| `formatAgentSnapshot` / `formatForAgent` | `layout-scan` | Token-efficient snapshot or full agent diagnostic output |
| `diffLayoutReports` / `formatDiffForAgent` | `layout-scan` | Fingerprint-based regression diffing & CLS delta reporting |
| `formatGitHubPrComment` / `formatSarif` | `layout-scan` | PR Markdown table (safe embeds/fences) or SARIF 2.1.0 export |
| `expectNoLayoutBugs` / `captureAnnotatedScreenshot` | `layout-scan/playwright` | Playwright CI assertion & numbered PNG screenshot annotator |
| `layout-scan check` / `layout-scan mcp` | CLI binary | Headless URL audit (`--check-a11y`, `--format sarif`, `--pr-comment`, `--screenshot`) & MCP server |

---

## Documentation

- **[Full Guide (GitHub Actions PR CI, Screenshots, MCP, 15+ Stacking Rules) →](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md)**
- **[Security Policy (`SECURITY.md`) →](https://github.com/ytahirkose/layout-scan/blob/main/SECURITY.md)**
- **[Live CSS Nightmare Playground →](https://ytahirkose.github.io/layout-scan/)**
- **[Changelog →](https://github.com/ytahirkose/layout-scan/blob/main/CHANGELOG.md)**
- **[AI Agent Context (`llms.txt`) →](https://github.com/ytahirkose/layout-scan/blob/main/llms.txt)**

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
