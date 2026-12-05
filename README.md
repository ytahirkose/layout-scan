# layout-scan

Zero-dependency CSS geometry & layout bug X-ray for CLS, mobile overflow, trapped `z-index` stacking contexts, and broken `position: sticky`.

[![npm version](https://img.shields.io/npm/v/layout-scan.svg)](https://www.npmjs.com/package/layout-scan)
[![Live Demo](https://img.shields.io/badge/demo-live-0EA5E9.svg)](https://ytahirkose.github.io/layout-scan/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](https://github.com/ytahirkose/layout-scan/blob/main/package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](https://github.com/ytahirkose/layout-scan/blob/main/tsconfig.json)
[![MIT License](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/ytahirkose/layout-scan/blob/main/LICENSE)

**[Live Demo →](https://ytahirkose.github.io/layout-scan/)** · **[Full Guide & CI/MCP Setup →](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md)**

## Install

```bash
npm i -D layout-scan
npx layout-scan check http://localhost:3000             # Audit mobile & desktop via Playwright or Chrome CDP
claude mcp add layout-scan -- npx -y layout-scan mcp  # Wire stdio MCP server (audit_url + get_ci_guard)
```

## Quick Start

```ts
import { startLayoutScan } from 'layout-scan';

if (process.env.NODE_ENV === 'development') startLayoutScan();
```

In Playwright CI (`zero` app bundle changes needed):

```ts
import { expectNoLayoutBugs } from 'layout-scan/playwright';

await expectNoLayoutBugs(page, { maxCls: 0.1, waitForClsMs: 250 });
```

---

## Highlights

- **Trapped `z-index` & Captured `fixed`**: Checks all 15+ W3C stacking-context triggers, exempts `:modal`/`:popover-open` & root `isolation: isolate`, and catches `position: fixed` trapped by `transform`/`filter`.
- **Broken `position: sticky`**: Flags `overflow: hidden`, non-scrolling `auto`/`scroll`, missing insets, and `no-scroll-room` while respecting `overflow: clip`.
- **Horizontal Overflow & CWV CLS**: Finds `+Npx` overflowing culprits (`window.scrollX`-aware) and Core Web Vitals session-window CLS with `dx`/`dy` ghost overlays.
- **Shadow DOM HUD & React Fiber**: Isolated HUD (`Alt+Shift+L`, Z-Index Inspect dual-highlight connector), `:nth-of-type(N)` unique selectors, and React 19 `_debugStack` / React 18 `_debugSource` attribution.
- **CLI, MCP Server & Playwright**: Run `layout-scan check <url>`, `layout-scan mcp`, or `expectNoLayoutBugs(page)` with `formatForAgent(report)` root-cause output.

---

## API Overview

| Export / Command | Target | Purpose |
| --- | --- | --- |
| `startLayoutScan()` / `scanLayout()` | `layout-scan` | Mount live Shadow DOM HUD or run synchronous SSR-safe audit |
| `diagnoseStackingContext(el)` | `layout-scan` | Trace trapping ancestor, CSS trigger, and full stacking chain |
| `formatForAgent(report)` | `layout-scan` | Compact Markdown root-cause & minimal fix output for AI agents |
| `expectNoLayoutBugs` / `auditPageLayout` | `layout-scan/playwright` | Playwright / Puppeteer CI assertion and raw report audit |
| `layout-scan check` / `layout-scan mcp` | CLI binary | Headless URL auditing & zero-dep stdio JSON-RPC 2.0 MCP server |

---

## Documentation

- **[Full Guide (Playwright CI, CLI Flags, MCP, 15+ Stacking Rules) →](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md)**
- **[Live CSS Nightmare Playground →](https://ytahirkose.github.io/layout-scan/)**
- **[Changelog →](https://github.com/ytahirkose/layout-scan/blob/main/CHANGELOG.md)**
- **[AI Agent Context (`llms.txt`) →](https://github.com/ytahirkose/layout-scan/blob/main/llms.txt)**

MIT © [Yasar Tahir Kose](https://github.com/ytahirkose)
