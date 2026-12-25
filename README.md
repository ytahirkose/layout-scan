# layout-scan

A modal opens behind the page. A sticky header does not stick. The page scrolls sideways on a phone. `layout-scan` loads the page in a browser, finds the element that causes the bug and tells you which CSS to change.

[![npm](https://img.shields.io/npm/v/layout-scan.svg)](https://www.npmjs.com/package/layout-scan)
[![CI](https://github.com/ytahirkose/layout-scan/actions/workflows/ci.yml/badge.svg)](https://github.com/ytahirkose/layout-scan/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-yellow.svg)](https://github.com/ytahirkose/layout-scan/blob/main/LICENSE)

## Install

```bash
npm i -D layout-scan
```

It has no runtime dependencies. The CLI uses Playwright if your project has it. Otherwise it starts an installed Chrome, Chromium or Edge, which needs Node 22 or later.

## Check a page

```bash
npx layout-scan check http://localhost:3000
```

```text
## TRAPPED Z-INDEX
- [HIGH] #plan-popover (z-index: 9999) | trapped by #feature-card (transform: matrix(1, 0, 0, 1, 0, 0), z-index: auto)
  fix: Portal this fixed element to document.body, or remove transform: matrix(1, 0, 0, 1, 0, 0) from #feature-card (which captures fixed positioning).
```

The page is checked at 375x812 and 1280x800. The exit code is `0` for a pass, `1` for findings and `2` if the audit could not run.

## What it finds

- **Stacking:** a high `z-index` or `position: fixed` that an ancestor traps, for example with `transform` or `filter`.
- **Sticky:** `position: sticky` stopped by an ancestor's `overflow`, a missing inset or a parent with no room to scroll.
- **Overflow:** the element or text that makes the page scroll sideways.
- **Layout shift:** the CLS score and the elements that moved.
- **Touch targets and contrast:** WCAG 2.2 AA target size and text contrast. These only fail the check with `--check-a11y`.

In React development builds, findings also name the component and its source line.

## Use it in CI

Existing apps usually have findings already. Record them once and commit the file. After that only new ones fail:

```bash
npx layout-scan check http://localhost:3000 --baseline .layout-baseline.json --update-baseline
npx layout-scan check http://localhost:3000 --baseline .layout-baseline.json --format github
```

Or check a page inside a Playwright test:

```ts
import { test } from '@playwright/test';
import { expectNoLayoutBugs } from 'layout-scan/playwright';

test('checkout has no layout bugs', async ({ page }) => {
  await page.goto('http://localhost:3000/checkout');
  await expectNoLayoutBugs(page, { maxCls: 0.1 });
});
```

Reports are also available as JSON, SARIF and a pull request comment. The [guide](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md) shows a full GitHub Actions workflow.

## Use it from a coding agent

`layout-scan mcp` is an MCP server on stdio. For Claude Code:

```bash
claude mcp add layout-scan -- npx -y layout-scan mcp --allowed-hosts localhost:3000,127.0.0.1:3000
```

The browser can then only reach the hosts and ports you list. Without `--allowed-hosts` it can open any address your machine can reach. The guide has the [configuration for other clients](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md#mcp-server).

## Use it in the browser

This shows a panel that marks the findings on the page while you develop:

```ts
import { startLayoutScan } from 'layout-scan';

if (process.env.NODE_ENV === 'development') startLayoutScan();
```

## Limits

- Iframes and closed shadow roots are not scanned. Check the document of an iframe on its own.
- Contrast is not judged where an image, gradient or another layer lies behind the text.
- It checks one state of the page: open the menu or modal first, for example in a Playwright test.
- It is not a full accessibility or performance audit. Use axe-core and Lighthouse for those.

## Links

- [Guide](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md): all options, the API and the output formats
- [Demo](https://ytahirkose.github.io/layout-scan/)
- [Changelog](https://github.com/ytahirkose/layout-scan/blob/main/CHANGELOG.md)
- [Security policy](https://github.com/ytahirkose/layout-scan/blob/main/SECURITY.md)
- For AI tools: [llms.txt](https://github.com/ytahirkose/layout-scan/blob/main/llms.txt), [MCP listing on Glama](https://glama.ai/mcp/servers/ytahirkose/layout-scan), or the skill with `npx skills add ytahirkose/layout-scan`

MIT © [Yaşar Tahir Köse](https://github.com/ytahirkose)
