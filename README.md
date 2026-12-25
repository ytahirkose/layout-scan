# layout-scan

Zero-dependency CSS layout auditor for developers and AI agents. Catches trapped `z-index`, broken `position: sticky`, horizontal overflow, CLS shifts, small touch targets, and low contrast via CLI, MCP server, or Playwright.

[![npm](https://img.shields.io/npm/v/layout-scan.svg)](https://www.npmjs.com/package/layout-scan)
[![CI](https://github.com/ytahirkose/layout-scan/actions/workflows/ci.yml/badge.svg)](https://github.com/ytahirkose/layout-scan/actions/workflows/ci.yml)
[![Demo](https://img.shields.io/badge/demo-live-0EA5E9.svg)](https://ytahirkose.github.io/layout-scan/)
[![License](https://img.shields.io/badge/license-MIT-yellow.svg)](https://github.com/ytahirkose/layout-scan/blob/main/LICENSE)

[Demo](https://ytahirkose.github.io/layout-scan/) · [Guide](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md) · [Security](https://github.com/ytahirkose/layout-scan/blob/main/SECURITY.md) · [Glama MCP](https://glama.ai/mcp/servers/ytahirkose/layout-scan) · [Changelog](https://github.com/ytahirkose/layout-scan/blob/main/CHANGELOG.md)

## Install

```bash
npm i -D layout-scan
npx layout-scan check http://localhost:3000 --check-a11y --pr-comment --screenshot layout.png
claude mcp add layout-scan -- npx -y layout-scan mcp --allowed-hosts localhost:3000,127.0.0.1:3000
```

Prefer `host:port` in `--allowed-hosts` so the audited page cannot reach other local services. Exit codes: `0` pass, `1` findings, `2` audit could not run (add `--allow-http-errors` to scan 4xx/5xx pages).

For existing apps, record a baseline once and fail CI only on new regressions:

```bash
npx layout-scan check http://localhost:3000 --baseline .layout-baseline.json --update-baseline
npx layout-scan check http://localhost:3000 --baseline .layout-baseline.json --format github
```

## Quick Start

```ts
import { formatAgentSnapshot, scanLayout, startLayoutScan } from 'layout-scan';

if (process.env.NODE_ENV === 'development') startLayoutScan();
console.log(formatAgentSnapshot(scanLayout(), { format: 'text', maxPerCategory: 5 }));
```

In Playwright CI:

```ts
import { auditPageLayout, captureAnnotatedScreenshot, expectNoLayoutBugs } from 'layout-scan/playwright';

const report = await auditPageLayout(page, { waitForClsMs: 250 });
await captureAnnotatedScreenshot(page, report, 'layout-report.png');
await expectNoLayoutBugs(page, {
  maxCls: 0.1,
  failOn: { touchTargets: true, contrast: true },
});
```

## What it catches

- **Stacking & `fixed`**: Checks 15+ W3C stacking-context triggers and flags `position: fixed` captured by `transform`/`filter` ancestors.
- **`position: sticky`**: Flags `overflow: hidden`, non-scrolling `auto`/`scroll`, missing insets, and lack of scroll room (respects `overflow: clip`).
- **Overflow & CLS**: Pinpoints horizontal overflow (`window.scrollX`-aware) and Core Web Vitals CLS shifts with React `file:line` source hints.
- **WCAG 2.2 checks (opt-in)**: `findSmallTouchTargets` (`<24px` with spacing exception) and `findLowContrastElements` (alpha-composited, dark-scheme aware, suggests a compliant hex color).
- **CI & MCP outputs**: `formatAgentSnapshot`, `diffLayoutReports`, `compareWithBaseline`, `formatGitHubPrComment`, `formatGitHubAnnotations`, and SARIF 2.1.0 (`--format agent|json|pr-comment|sarif|github`).

## When to use

Use `axe-core` for full WCAG/ARIA rule coverage or Lighthouse for overall performance and SEO audits. Use `layout-scan` when you want fast, zero-dependency checks for CSS geometry bugs (`z-index`, `sticky`, overflow, CLS) with token-efficient MCP output, baseline gating, and annotated PR screenshots.

## Docs

- [Full Guide](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md) · [Changelog](https://github.com/ytahirkose/layout-scan/blob/main/CHANGELOG.md) · [SECURITY.md](https://github.com/ytahirkose/layout-scan/blob/main/SECURITY.md)
- [llms.txt](https://github.com/ytahirkose/layout-scan/blob/main/llms.txt) · [llms-full.txt](https://github.com/ytahirkose/layout-scan/blob/main/llms-full.txt) · skill: `npx skills add ytahirkose/layout-scan`

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
