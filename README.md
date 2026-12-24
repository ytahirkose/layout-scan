# layout-scan

Zero-dependency CSS geometry, CLS, stacking-context, sticky, overflow, WCAG touch-target, and color-contrast X-ray — with token-efficient AI agent snapshots, MCP server, CLI URL checker, baseline gating, SARIF 2.1.0 / GitHub annotations, and Playwright CI assertions.

[![npm version](https://img.shields.io/npm/v/layout-scan.svg)](https://www.npmjs.com/package/layout-scan)
[![CI](https://github.com/ytahirkose/layout-scan/actions/workflows/ci.yml/badge.svg)](https://github.com/ytahirkose/layout-scan/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/demo-live-0EA5E9.svg)](https://ytahirkose.github.io/layout-scan/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](https://github.com/ytahirkose/layout-scan/blob/main/package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](https://github.com/ytahirkose/layout-scan/blob/main/tsconfig.json)
[![MIT License](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/ytahirkose/layout-scan/blob/main/LICENSE)

**[Live Demo →](https://ytahirkose.github.io/layout-scan/)** · **[Full Guide & GitHub PR CI Setup →](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md)** · **[Security Policy →](https://github.com/ytahirkose/layout-scan/blob/main/SECURITY.md)**

## Install

```bash
npm i -D layout-scan
npx layout-scan check http://localhost:3000 --check-a11y --pr-comment --screenshot layout.png
claude mcp add layout-scan -- npx -y layout-scan mcp --allowed-hosts localhost:3000,127.0.0.1:3000
```

Cursor / VS Code / other MCP clients (`io.github.ytahirkose/layout-scan` in the MCP registry):

```json
{ "mcpServers": { "layout-scan": { "command": "npx", "args": ["-y", "layout-scan", "mcp", "--allowed-hosts", "localhost:3000,127.0.0.1:3000"] } } }
```

Replace `3000` with your dev server's port(s). Prefer `host:port` entries: a bare `localhost` would let the audited page reach every local service on that host.

Agent skill: `npx skills add ytahirkose/layout-scan` (installs `skills/layout-scan/SKILL.md`). Exit codes: `0` pass, `1` layout bugs, `2` the audit could not run (e.g. an HTTP 404 page; `--allow-http-errors` to audit it anyway).

Adopting on an existing app? Record today's findings once, then fail CI only on **new** ones:

```bash
npx layout-scan check http://localhost:3000 --baseline .layout-baseline.json --update-baseline   # once, commit the file
npx layout-scan check http://localhost:3000 --baseline .layout-baseline.json --format github     # in CI
npx layout-scan check http://localhost:3000 --viewport 390x844,768x1024 --ignore "#chat-widget"  # custom sizes, skip 3rd-party UI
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

| Capability | `layout-scan` | `@playwright/mcp` | `chrome-devtools-mcp` | `axe-core` | Lighthouse |
| --- | :---: | :---: | :---: | :---: | :---: |
| Runtime dependencies | **0** | Multiple | Multiple | 0 | Heavy |
| Trapped `z-index` / captured `fixed` root-cause | ✅ (15+ W3C rules) | ❌ | ❌ | ❌ | ❌ |
| Broken `position: sticky` (`hidden` vs `clip`) | ✅ | ❌ | ❌ | ❌ | ❌ |
| Mobile horizontal overflow (box, text content, page) | ✅ | ❌ | ❌ | ❌ | Partial |
| Live CLS ghost arrows + React 19/18 file:line | ✅ | ❌ | Trace insight | ❌ | Score/nodes |
| Touch targets (`<24px`/`<44px`) & crowding | ✅ (WCAG 2.2) | ❌ | Via Lighthouse | ✅ | ✅ |
| Color contrast + deterministic hex fix | ✅ (alpha-composited, dark-scheme aware) | ❌ | Via Lighthouse | ✅ | ✅ |
| Token-efficient MCP tool with typed (`structuredContent`) results | ✅ (`get_layout_snapshot`, `audit_url`) | Accessibility tree | Perf trace / Lighthouse | ❌ | ❌ |
| SARIF 2.1.0 + PR comment + annotated PNG | ✅ | ❌ | ❌ | Via wrappers | JSON/HTML |
| GitHub Actions annotations + baseline (new-only) gating | ✅ | ❌ | ❌ | ❌ | Via LHCI |

---

## Highlights

- **Trapped `z-index` & Captured `fixed`**: Checks all 15+ W3C stacking-context triggers, exempts `:modal`/`:popover-open` & root `isolation: isolate`, distinguishes latent vs. active traps, and flags `position: fixed` captured by `transform`/`filter`.
- **Broken `position: sticky`**: Flags `overflow: hidden`, non-scrolling `auto`/`scroll`, missing insets, and `no-scroll-room` while respecting `overflow: clip`.
- **Horizontal Overflow & CWV CLS**: Finds `+Npx` overflowing culprits (`window.scrollX`-aware, `position: fixed` aware) and Core Web Vitals session-window CLS with `dx`/`dy` ghost overlays.
- **WCAG 2.2 Touch Targets & Color Contrast (opt-in CI gate)**: `findSmallTouchTargets` checks interactive hit areas (`< 24px` error unless the WCAG 2.5.8 spacing exception passes, inline links in sentences and `.sr-only` skip links exempt, `< 44px` mobile/tablet warning); `findLowContrastElements` alpha-composites ancestor backgrounds (supporting `rgb`/`rgba`/modern `rgb(r g b / a)`/hex/`oklch`/`oklab`/`lch`/`lab`/`color(srgb|display-p3)`/`transparent`/CSS named colors) and emits a deterministic compliant `suggestedColor` hex fix. Enable CI failure via `--check-a11y` or `failOn: { touchTargets: true, contrast: true }`.
- **Token-Efficient Agent Snapshots & MCP Server**: `formatAgentSnapshot(report, { format: 'text' | 'json', maxPerCategory, includeRects })` and MCP tool `get_layout_snapshot` (sharing `--allow-file-urls` / `--allowed-hosts` guards with `audit_url`).
- **GitHub PR Comments, Regression Diffing & SARIF 2.1.0**: Safe Markdown PR tables, fingerprint-based diffs (`diffLayoutReports`), and GitHub Code Scanning SARIF 2.1.0 logs with 6 rules.
- **Agent-Ready MCP (v1.6)**: MCP 2025-11-25 with typed `structuredContent` results, bounded output on huge pages, an opt-in annotated screenshot (capped, ~1.4k image tokens at 1280x800), and an `--allowed-hosts` allowlist enforced for the whole headless browser (frames, workers, service workers, WebSockets and redirects go through a loopback proxy that refuses other hosts; see SECURITY.md for the exact coverage and limits).
- **Fewer False Passes (v1.6)**: text-content overflow (long URLs, `pre`/`code`/`table`) and unexplained page scroll, dark-`color-scheme` contrast, HTTP error pages rejected, and identical mobile emulation with or without Playwright (missing `<meta name="viewport">` is flagged).
- **Baseline Gating & GitHub Annotations (v1.5)**: `compareWithBaseline` / `--baseline` fail CI only on new blocking findings; `formatGitHubAnnotations` / `--format github` annotate the workflow run and PR diff (React `file:line`); `--viewport WxH` and `ignoreSelectors` / `--ignore` for custom sizes and third-party widgets.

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
| `formatGitHubAnnotations` | `layout-scan`, `layout-scan/playwright` | GitHub Actions `::error`/`::warning` annotations (repo-relative `file`/`line`) |
| `compareWithBaseline` / `parseBaselineReports` | `layout-scan`, `layout-scan/playwright` | Fail only on new blocking findings vs a saved JSON report |
| `expectNoLayoutBugs` / `captureAnnotatedScreenshot` | `layout-scan/playwright` | Playwright CI assertion & numbered PNG screenshot annotator |
| `layout-scan check` / `layout-scan mcp` | CLI binary | Headless URL audit (`--check-a11y`, `--viewport WxH`, `--ignore`, `--baseline`, `--format sarif\|github`, `--pr-comment`, `--screenshot`, `--allow-http-errors`) & MCP server |

---

## Documentation

- **[Full Guide (GitHub Actions PR CI, Screenshots, MCP, 15+ Stacking Rules) →](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md)**
- **[Security Policy (`SECURITY.md`) →](https://github.com/ytahirkose/layout-scan/blob/main/SECURITY.md)**
- **[Live CSS Nightmare Playground →](https://ytahirkose.github.io/layout-scan/)**
- **[Changelog →](https://github.com/ytahirkose/layout-scan/blob/main/CHANGELOG.md)**
- **[AI Agent Context (`llms.txt`) →](https://github.com/ytahirkose/layout-scan/blob/main/llms.txt)**

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
