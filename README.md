# layout-scan

Zero-dependency CSS geometry & layout bug X-ray for CLS, mobile overflow, trapped `z-index` stacking contexts, and broken `position: sticky`.

[![npm version](https://img.shields.io/npm/v/layout-scan.svg)](https://www.npmjs.com/package/layout-scan)
[![Live Demo](https://img.shields.io/badge/demo-live-0EA5E9.svg)](https://ytahirkose.github.io/layout-scan/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](https://github.com/ytahirkose/layout-scan/blob/main/package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](https://github.com/ytahirkose/layout-scan/blob/main/tsconfig.json)
[![MIT License](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/ytahirkose/layout-scan/blob/main/LICENSE)

**[Live Demo →](https://ytahirkose.github.io/layout-scan/)** · **[Full Guide & GitHub PR CI Setup →](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md)**

## Install

```bash
npm i -D layout-scan
npx layout-scan check http://localhost:3000 --pr-comment --screenshot layout.png
claude mcp add layout-scan -- npx -y layout-scan mcp
```

## Quick Start

```ts
import { startLayoutScan } from 'layout-scan';

if (process.env.NODE_ENV === 'development') startLayoutScan();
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
const report = await auditPageLayout(page, { waitForClsMs: 250 });
if (isLayoutReportFailing(report, { maxCls: 0.1 })) {
  await captureAnnotatedScreenshot(page, report, 'layout-report.png');
}
const markdown = formatGitHubPrComment(report, { maxCls: 0.1, screenshotArtifactName: 'layout-report.png' });
await expectNoLayoutBugs(page, { maxCls: 0.1, waitForClsMs: 250 });
```

---

## Highlights

- **Trapped `z-index` & Captured `fixed`**: Checks all 15+ W3C stacking-context triggers, exempts `:modal`/`:popover-open` & root `isolation: isolate`, and flags `position: fixed` captured by `transform`/`filter`.
- **Broken `position: sticky`**: Flags `overflow: hidden`, non-scrolling `auto`/`scroll`, missing insets, and `no-scroll-room` while respecting `overflow: clip`.
- **Horizontal Overflow & CWV CLS**: Finds `+Npx` overflowing culprits (`window.scrollX`-aware) and Core Web Vitals session-window CLS with `dx`/`dy` ghost overlays.
- **GitHub PR Comments & Annotated Screenshots**: Emit PR Markdown tables + collapsible CSS fixes via `formatGitHubPrComment` / `--pr-comment` and capture color-coded numbered screenshots via `captureAnnotatedScreenshot` / `--screenshot`.
- **Regression Diffing & SARIF 2.1.0 Code Scanning**: Compare baseline vs. current reports via `diffLayoutReports` / `formatDiffForAgent`, and export SARIF 2.1.0 logs for GitHub Code Scanning via `formatSarif` or `layout-scan check <url> --format sarif`.
- **Shadow DOM HUD, CLI & MCP Server**: Isolated HUD (`Alt+Shift+L`, Z-Index Inspect), `layout-scan check`, and zero-dep stdio JSON-RPC 2.0 `layout-scan mcp`.

---

## API Overview

| Export / Command | Target | Purpose |
| --- | --- | --- |
| `startLayoutScan()` / `scanLayout()` | `layout-scan` | Mount live Shadow DOM HUD or run synchronous SSR-safe audit |
| `diagnoseStackingContext(el)` | `layout-scan` | Trace trapping ancestor, CSS trigger, and full stacking chain |
| `diffLayoutReports` / `formatDiffForAgent` | `layout-scan` | Fingerprint-based regression diffing & CLS delta reporting |
| `formatForAgent` / `formatGitHubPrComment` / `formatSarif` | `layout-scan` | Compact agent fixes, PR Markdown table, or SARIF 2.1.0 export |
| `expectNoLayoutBugs` / `captureAnnotatedScreenshot` | `layout-scan/playwright` | Playwright CI assertion & numbered PNG screenshot annotator |
| `layout-scan check` / `layout-scan mcp` | CLI binary | Headless URL audit (`--format sarif`, `--pr-comment`, `--screenshot`) & MCP server |

---

## Documentation

- **[Full Guide (GitHub Actions PR CI, Screenshots, MCP, 15+ Stacking Rules) →](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md)**
- **[Live CSS Nightmare Playground →](https://ytahirkose.github.io/layout-scan/)**
- **[Changelog →](https://github.com/ytahirkose/layout-scan/blob/main/CHANGELOG.md)**
- **[AI Agent Context (`llms.txt`) →](https://github.com/ytahirkose/layout-scan/blob/main/llms.txt)**

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
