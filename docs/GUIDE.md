# layout-scan guide

For `layout-scan` v1.8.0. The [README](https://github.com/ytahirkose/layout-scan#readme) has the short version, the [changelog](https://github.com/ytahirkose/layout-scan/blob/main/CHANGELOG.md) says which version added what.

- [What is checked](#what-is-checked)
- [Command line](#command-line)
- [Baselines](#baselines)
- [MCP server](#mcp-server)
- [Playwright and Puppeteer](#playwright-and-puppeteer)
- [GitHub Actions](#github-actions)
- [Browser panel](#browser-panel)
- [API](#api)

## What is checked

### Trapped `z-index` and `position: fixed`

An element with a high `z-index` cannot rise above content outside its stacking context. The report names the ancestor that creates the context, the CSS property that does it and the element that covers yours.

These triggers are known: `transform`, `translate`, `scale`, `rotate`, `opacity` below 1, `filter`, `backdrop-filter`, `perspective`, `clip-path`, `mask`, `view-transition-name`, `isolation`, `mix-blend-mode`, `contain`, `content-visibility`, `offset-path`, `will-change`, `transform-style: preserve-3d`, `position: fixed` or `sticky`, and a `z-index` on a positioned element or a flex or grid item.

| Severity | Meaning | Fails the check |
| :--- | :--- | :--- |
| `high` | `position: fixed` is captured by an ancestor and no longer relative to the viewport | yes |
| `medium` | something that overlaps the element is painted above it | yes |
| `low` | trapped, but nothing covers it right now | only with `failOn.latentStacking` |

Open modal dialogs and popovers are exempt, because the browser paints them above everything. So are `#__next`, `#root`, `#app`, `[data-radix-portal]` and `[data-overlay-container]` when `isolation: isolate` is their only trigger.

### Broken `position: sticky`

- `ancestor-overflow`: an ancestor has `overflow: hidden`, or an `auto`/`scroll` that never scrolls because the box grows with its content.
- `missing-inset`: `top`, `bottom`, `left` and `right` are all `auto`.
- `no-scroll-room`: the element fills its parent, so there is no room to stick.

`overflow: clip` is fine. So is a real scroll panel, also while its content is too short to scroll.

### Horizontal overflow

- `box` (the default kind): the element is wider than the viewport or placed past its edge.
- `content`: the box fits, but a long word, a URL, a code line or a table sticks out.
- `document`: the page scrolls sideways and no visible element explains it.

Only the element that causes the overflow is reported, not its ancestors and descendants. Content clipped by an ancestor is ignored. So are links parked off-screen and empty decorations that reach past the left edge.

### Layout shift

The score is the Core Web Vitals one: the largest session window, with gaps of at most 1 s and a length of at most 5 s. Shifts right after user input do not count. It comes from the browser's `layout-shift` entries, which only Chromium has.

### Touch targets and contrast

These are listed in every report but only fail the check with `--check-a11y` or `failOn`.

- **Touch targets** (WCAG 2.5.8): below 24px is an `error`, unless there is enough space around the target. Below 44px is a `warning` on viewports up to 1024px. Links inside a sentence and visually hidden elements are exempt.
- **Contrast** (WCAG 1.4.3): 4.5:1 for normal text and 3:1 for large text. The report suggests a color that passes. Text is skipped if its background cannot be known from CSS colors: an image, a gradient, or another layer behind it.

### Scope

Open shadow roots are scanned, and slotted content is judged by the component it is rendered in. Selectors then look like `host >>> inner`. Iframes and closed shadow roots are not scanned; check the document of an iframe on its own. Elements nested deeper than 200 levels are skipped (`maxDepth`).

## Command line

```bash
npx layout-scan check http://localhost:3000
npx layout-scan check http://localhost:3000 --mobile --max-cls 0.05
npx layout-scan check http://localhost:3000 --viewport 390x844,768x1024 --ignore "#chat-widget"
npx layout-scan check http://localhost:3000 --pr-comment --screenshot layout-report.png
```

| Option | Effect |
| :--- | :--- |
| `--mobile`, `--desktop` | Check only 375x812 or only 1280x800. The default is both. |
| `--viewport <WxH>` | Check other sizes. Repeat it or separate sizes with commas. |
| `--max-cls <n>` | Highest accepted CLS score. Default `0.1`. |
| `--wait-cls <ms>` | How long to collect layout shifts after loading. Default `250`. |
| `--check-a11y` | Also fail on touch targets and contrast. |
| `--ignore <selector>` | Skip matching elements, such as a chat widget. Repeatable. |
| `--baseline <file>` | Fail only on findings that are not in the file. |
| `--update-baseline` | Write the current result to the baseline file. |
| `--format <format>` | `agent` (default), `json`, `pr-comment`, `sarif` or `github`. |
| `-o`, `--output <file>` | Write the report to a file instead of stdout. |
| `--max-per-category <n>` | List fewer findings. Counts and the verdict still use all of them. |
| `--allow-http-errors` | Check the page even if it answers with HTTP 400 or higher. |
| `--screenshot <path>` | Save a PNG with the findings marked. |
| `--screenshot-url <url>` | Embed this image in the `pr-comment` output. |

`--json` and `--pr-comment` are short for the two formats. Other commands: `--snippet`, `--ci`, `--agent-prompt` and `--bookmarklet` print ready-made code or text, and `mcp` starts the MCP server.

**Exit codes.** `0` is a pass. `1` means findings (with `--baseline`: new ones). `2` means the audit could not run, for example because of a wrong option, a failed navigation or an HTTP error page. Reports go to stdout even if the check fails. Errors go to stderr.

**Browser.** The CLI uses `playwright` or `playwright-core` from the current project. Without one it starts an installed Chrome, Chromium or Edge, which needs Node 22 or later. Set `LAYOUT_SCAN_BROWSER_PATH` if the browser is somewhere unusual.

**URLs.** Write the scheme: `http://`, `https://` or `file://`. Only `localhost:3000` and `127.0.0.1:3000` work without it. Anything else is refused with a hint, because a file name must not turn into a DNS lookup.

**When a page counts as loaded.** After the `load` event the CLI waits until the network has been quiet for 500 ms, for at most 5 s, and then for `--wait-cls`. Raise `--wait-cls` if your app renders later than that.

**Mobile viewports.** Below 768px the page is loaded as on a touch device. Without `<meta name="viewport">` it is laid out 980px wide, as on a real phone, and the report has a warning.

### Output formats

- `json`: one report for a single viewport, else `{ url, passed, maxCls, reports }`.
- `sarif`: SARIF 2.1.0 for GitHub code scanning.
- `github`: workflow annotations, at most 50 lines. React source locations inside the repository put them on the changed lines.
- `pr-comment`: a Markdown table with the details folded, kept below GitHub's size limit. A local `--screenshot` is only mentioned by name; use `--screenshot-url` to embed an image.

## Baselines

```bash
npx layout-scan check http://localhost:3000 --baseline .layout-baseline.json --update-baseline
npx layout-scan check http://localhost:3000 --baseline .layout-baseline.json --format github
```

The first command records the current findings. Commit the file. The second one compares each viewport with it and fails only on new findings. CLS fails if it is above `--max-cls` and at least 0.05 worse than before.

The formats show the difference too. `pr-comment` gets a "New" column, `github` turns known findings into notices, `sarif` sets `baselineState`, and `json` gets a `baseline` key. In JSON the top-level `passed` ignores the baseline; read `baseline.passed`.

In code, use `compareWithBaseline(parseBaselineReports(json), reports, { maxCls, failOn })`.

## MCP server

For Claude Code:

```bash
claude mcp add layout-scan -- npx -y layout-scan mcp --allowed-hosts localhost:3000,127.0.0.1:3000
```

For Cursor and other clients:

```json
{
  "mcpServers": {
    "layout-scan": {
      "command": "npx",
      "args": ["-y", "layout-scan", "mcp", "--allowed-hosts", "localhost:3000,127.0.0.1:3000"]
    }
  }
}
```

The server speaks MCP `2026-07-28` and the older versions that start with `initialize` (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`).

| Tool | What it does | Arguments besides `url` |
| :--- | :--- | :--- |
| `audit_url` | Full report with causes and fixes | `viewport`, `maxCls`, `waitForClsMs`, `checkA11y`, `ignore`, `maxPerCategory` (25), `allowHttpErrors`, `screenshot` |
| `get_layout_snapshot` | Short summary with the top findings | `viewport`, `maxCls`, `waitForClsMs`, `checkA11y`, `ignore`, `maxPerCategory` (5), `allowHttpErrors`, `format`, `includeRects` |
| `get_ci_guard` | A Playwright test, setup snippet or agent prompt | takes no `url`, but `targetUrl`, `maxCls` and `mode` |

`viewport` is `mobile`, `desktop`, `both` or a size such as `390x844`. The first two tools also return `structuredContent` with `passed` and the counts per viewport, so a client does not have to parse the text. The text is capped at 60,000 characters.

`screenshot: true` adds a PNG of the first failing viewport. It is left out above 1920x1920 px or 1.5 MB. An image costs about `width * height / 750` tokens, so 1280x800 is about 1,400.

Audits run one at a time. If the client cancels a call, its browser is closed.

**Restricting the browser.** With `--allowed-hosts` all of the browser's traffic goes through a local proxy that refuses every other host. That includes iframes, workers, WebSockets and redirects. Write `host:port`: a host without a port allows every service on it. Refused requests are listed in the result's warnings. `file://` URLs are refused unless the server is started with `--allow-file-urls`.

An unknown option stops the server, so a typo cannot leave it unrestricted. On Linux, set `LAYOUT_SCAN_SANDBOX=1` to keep Chrome's sandbox when you audit pages you do not trust. [SECURITY.md](https://github.com/ytahirkose/layout-scan/blob/main/SECURITY.md) describes what is covered and what is not.

## Playwright and Puppeteer

```ts
import { test } from '@playwright/test';
import { expectNoLayoutBugs } from 'layout-scan/playwright';

test('checkout has no layout bugs on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('http://localhost:3000/checkout');

  await expectNoLayoutBugs(page, {
    maxCls: 0.1,
    waitForClsMs: 250,
    failOn: { touchTargets: true, contrast: true },
  });
});
```

The page is audited as it is, so wait for your content or open the menu first. The app itself does not need `layout-scan`.

`auditPageLayout` returns the report instead of throwing:

```ts
import type { Page } from '@playwright/test';
import {
  auditPageLayout,
  captureAnnotatedScreenshot,
  formatGitHubPrComment,
} from 'layout-scan/playwright';

export async function describeLayout(page: Page): Promise<string> {
  const report = await auditPageLayout(page);
  await captureAnnotatedScreenshot(page, report, 'layout-report.png', { fullPage: true });
  return formatGitHubPrComment(report, { url: page.url(), maxCls: 0.1 });
}
```

The screenshot marks overflow in red, sticky blockers in amber and stacking traps in violet.

## GitHub Actions

This checks the app on every pull request, posts the result as a comment and keeps the screenshot. Pull requests from forks get a read-only token, so the comment step fails for them.

```yaml
name: Layout
on: pull_request

jobs:
  layout:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - run: npm run build
      - name: Check the layout
        id: scan
        continue-on-error: true
        run: |
          npm run start -- --port 3000 &
          SERVER_PID=$!
          trap 'kill $SERVER_PID 2>/dev/null || true' EXIT
          npx wait-on http://localhost:3000
          npx layout-scan check http://localhost:3000 \
            --screenshot layout-report.png \
            --pr-comment --output pr-comment.md
      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: layout-report
          path: layout-report.png
      - uses: actions/github-script@v9
        if: always()
        with:
          script: |
            const fs = require('fs');
            await github.rest.issues.createComment({
              owner: context.repo.owner,
              repo: context.repo.repo,
              issue_number: context.issue.number,
              body: fs.readFileSync('pr-comment.md', 'utf8'),
            });
      - if: steps.scan.outcome == 'failure'
        run: exit 1
```

Pin the actions to a commit SHA if your policy asks for it.

## Browser panel

`startLayoutScan()` adds a panel to the page and marks the findings. It updates on resize and on layout shifts, and returns a function that removes it. Outside a browser it does nothing, so it is safe with server rendering.

- `Alt+Shift+L` minimizes or expands the panel.
- "Z-Index Inspect" lets you click an element and see which ancestor traps it. `Escape` cancels.
- The copy button puts the report on the clipboard as text for a coding agent.

For Next.js and React there is a [shadcn registry component](https://github.com/ytahirkose/layout-scan/blob/main/registry/layout-scan-dev.json). It loads the package only in development:

```tsx
import type { ReactNode } from 'react';
import { LayoutScanDev } from '@/components/layout-scan-dev';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <LayoutScanDev />
      </body>
    </html>
  );
}
```

## API

From `layout-scan`, for use in the page:

- `scanLayout(options?)` returns a `LayoutReport`.
- `startLayoutScan(options?)` and `stopLayoutScan()` control the panel.
- `findTrappedZIndexElements`, `findBrokenSticky`, `findOverflowElements`, `findSmallTouchTargets` and `findLowContrastElements` run one check each.
- `diagnoseStackingContext(el)` lists the stacking contexts around an element.
- `observeLayoutShifts(onShift, options?)` and `computeClsScore(entries)` work with layout shifts.
- `extractReactSource(el)` and `getSelectorPath(el)` describe an element.

Reports, also usable in Node:

- `formatForAgent(report, options?)`, `formatAgentSnapshot(report, options?)`, `formatGitHubPrComment(reports, options?)`, `formatGitHubAnnotations(reports, options?)` and `formatSarif(reports, options?)` turn reports into text or SARIF.
- `isLayoutReportFailing(report, options?)` and `countBlockingIssues(report, options?)` give the verdict.
- `parseBaselineReports(json)`, `compareWithBaseline(baselines, currents, options?)`, `diffLayoutReports`, `diffLayoutReportsByViewport` and `formatDiffForAgent` compare reports.

From `layout-scan/playwright`: `auditPageLayout(page, options?)`, `expectNoLayoutBugs(page, options?)` and `captureAnnotatedScreenshot(page, report, outputPath?, options?)`, plus the verdict, baseline and GitHub functions above.

Pass `ignoreSelectors: ['#chat-widget']` to skip elements you cannot change, or put `data-layout-scan-ignore` on them. [llms-full.txt](https://github.com/ytahirkose/layout-scan/blob/main/llms-full.txt) lists every option with its default.
