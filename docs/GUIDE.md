# layout-scan Guide & Reference

Complete guide for **`layout-scan` v1.7.4** — zero-dependency CSS geometry & layout bug X-ray for humans and AI coding agents.

- **[Live Interactive Demo →](https://ytahirkose.github.io/layout-scan/)**
- **[Changelog →](https://github.com/ytahirkose/layout-scan/blob/main/CHANGELOG.md)**

---

## Feature Matrix & Detection Rules

| Bug Class | What `layout-scan` Detects | Root-Cause Output |
| :--- | :--- | :--- |
| **Trapped `z-index` & `fixed`** | All 15+ W3C stacking-context triggers (`transform`, `translate`, `scale`, `rotate`, `opacity < 1`, `filter`, `backdrop-filter`, `perspective`, `clip-path`, `mask`, `view-transition-name`, `isolation: isolate`, `mix-blend-mode`, `contain`, `content-visibility`, `offset-path`, `will-change`, `transform-style: preserve-3d`, flex/grid child + `z-index`, positioned + `z-index`, `fixed`/`sticky`); exempts `:modal`/`:popover-open` top-layer & root `#__next`/`#root`/`#app`/`[data-radix-portal]`/`[data-overlay-container]` `isolation: isolate`; always flags `position: fixed` captured by `transform`/`filter`/etc. (`severity: 'high'`) | Exact trapping ancestor selector (with `:nth-of-type(N)` sibling disambiguation), triggering CSS property, full stacking chain, React 19 `_debugStack` / React 18 `_debugSource` `<Component> (file:line)` |
| **Broken `position: sticky`** | Ancestor `overflow: hidden`, non-scrolling `auto`/`scroll` containers on the active sticky axis, missing inset (`top`/`bottom`/`left`/`right` all `auto`), and axis-aware `no-scroll-room` in the parent (or the table, for table headers) (properly allows `overflow: clip` and genuinely scrollable `auto`/`scroll` containers) | Blocking ancestor selector + accurate `hidden` -> `clip` remediation |
| **Horizontal Overflow** | Visible elements exceeding viewport bounds, text that sticks out of a box that fits (`kind: 'content'`: long URLs, `pre`/`code`/`table`), and unexplained page scroll (`kind: 'document'`) (accounting for `window.scrollX`), excluding clipped ancestors and `<html style="overflow-x: hidden|clip">`, and deduplicating ancestor/descendant spam | Exact root culprit selector, `+Npx` overflow delta, direction (`left`/`right`/`both`), React source |
| **CLS Layout Shifts** | Real Chromium `PerformanceObserver({ type: 'layout-shift', buffered: true })` with CWV **max session window** scoring (1s gap / 5s max window), filtering `hadRecentInput: true` | Session CLS score, `dx`/`dy` vector arrows with ghost pre-shift outline, shifted selector, React source |
| **Touch Targets** *(v1.4.0, opt-in `--check-a11y`)* | `findSmallTouchTargets()` checks interactive elements against WCAG 2.2 AA SC 2.5.8: `< 24px` is an `error` only when the 24px-circle spacing exception fails (v1.5; well-spaced targets are `warning` + `spacingException: true`), `< 44px` is a mobile/tablet `warning`; inline links inside sentences and `.sr-only` skip links are exempt (v1.5) | Target selector, measured `width × height`, nearest interactive neighbor gap |
| **WCAG Contrast** *(v1.4.0, opt-in `--check-a11y`)* | `findLowContrastElements()` composites ancestor backgrounds against WCAG 2.1/2.2 AA (`4.5:1` normal, `3:1` large text) | Foreground/background colors, contrast ratio, deterministic `suggestedColor` hex fix |
| **Agent Snapshot** *(v1.4.0)* | `formatAgentSnapshot()` and MCP tool `get_layout_snapshot` emit compact, token-efficient Markdown summaries | Structured layout health snapshot ready for LLM coding agents |
| **Baseline & GitHub annotations** *(v1.5.0)* | `compareWithBaseline()` / `--baseline` fail only on NEW blocking findings; `formatGitHubAnnotations()` / `--format github` annotate the run and PR diff; `--viewport WxH`, `ignoreSelectors` / `--ignore` | New-vs-persisting diff per viewport, `::error file=src/Hero.tsx,line=12::...` lines |

---

## Live CLI URL Audit (`layout-scan check`)

Audit any local dev server or staging URL directly from your terminal or CI without adding `layout-scan` to the app bundle:

```bash
npx layout-scan check http://localhost:3000
npx layout-scan check http://localhost:3000 --mobile --max-cls 0.05
npx layout-scan check https://example.com --desktop --json
npx layout-scan check http://localhost:3000 --pr-comment --screenshot artifacts/layout-report.png
npx layout-scan check http://localhost:3000 --viewport 390x844,768x1024 --ignore "#intercom-container"
npx layout-scan check http://localhost:3000 --baseline .layout-baseline.json --update-baseline  # record once
npx layout-scan check http://localhost:3000 --baseline .layout-baseline.json --format github    # CI: new findings only
```

- Automatically tries project-installed `playwright` / `playwright-core`, or launches local Chrome / Chromium / Edge headless via zero-dependency Node CDP (`fetch` + `WebSocket`).
- Audits `375x812` (mobile) and `1280x800` (desktop) by default, prints `formatForAgent(report)` (or `--json` / `--pr-comment`), writes an annotated PNG with `--screenshot <path>`, exits `1` on layout regressions and `2` when the audit cannot run.

### All CLI Commands & Flags

```bash
npx layout-scan check <url> [--mobile] [--desktop] [--viewport <WxH>[,<WxH>]] [--max-cls 0.1] [--wait-cls 250] [--check-a11y] \
  [--ignore <selector>]... [--baseline <file> [--update-baseline]] [--format agent|json|pr-comment|sarif|github] \
  [-o|--output <file>] [--max-per-category <n>] [--allow-http-errors] [--screenshot <path>] [--screenshot-url <url>]
npx layout-scan mcp             # Start stdio MCP server
npx layout-scan --snippet       # Print 1-line dev setup
npx layout-scan --ci            # Print Playwright CI guard template
npx layout-scan --agent-prompt  # Print AI coding agent instructions
npx layout-scan --bookmarklet   # Print single-line browser bookmarklet URL
npx layout-scan --version       # Print version
npx layout-scan --help          # Show all CLI flags (also: npx layout-scan check --help)
```

Reports are always written to stdout (or `-o`/`--output <file>`), even when the audit fails; errors go to stderr.

**Exit codes (v1.6):** `0` pass, `1` layout bugs (with `--baseline`: only NEW blocking findings), `2` the audit could not run — usage error, navigation failure, HTTP `>= 400` page, unreadable baseline, I/O error. Error pages (404/500, auth walls) are no longer audited as if they were the app; pass `--allow-http-errors` to audit them anyway.

**When the page counts as ready (v1.7.2):** after the `load` event the audit waits until no request has been running for 500 ms (at most 5 s), then `--wait-cls`. If your app renders even later, raise `--wait-cls`. `auditPageLayout(page)` in Playwright audits the page as it is: wait for your content first.

**Mobile emulation & warnings (v1.6):** viewports narrower than 768px are emulated as touch devices that honour `<meta name="viewport">`, with Playwright and with the Chrome fallback alike. A page without the tag lays out at 980px like on a real phone, and the CLI prints a `## WARNINGS` line (stderr for non-agent formats). URLs need an explicit scheme (`http://`, `https://` or `file://`); only `localhost`/`127.0.0.1` shortcuts such as `localhost:3000` get `http://` automatically. A bare name like `example.com` is rejected with a hint, never guessed (a file name must not turn into a DNS lookup).

**Large pages (v1.6):** `--max-per-category <n>` limits how many findings per category the agent and PR-comment formats list (counts and the verdict still use every finding). `--format pr-comment` trims its diagnostics to stay under GitHub's comment size limit.

**Baseline-aware formats (v1.6):** with `--baseline`, `--format pr-comment` adds a "New" column and judges the header by new findings, `--format github` downgrades known findings to `::notice`, `--format sarif` sets `baselineState`, and `--format json` keeps its usual shape (a single report for one viewport, the `{ url, passed, maxCls, reports }` wrapper otherwise) plus a top-level `baseline` key (`file`, `passed`, `newBlockingIssues`, `perViewport`). The top-level `passed` of the wrapper is still the plain verdict; the baseline verdict is `baseline.passed`.

**Baseline gating (v1.5):** `--baseline <file> --update-baseline` writes the current JSON result (commit it); later runs with `--baseline <file>` compare per viewport and fail only on new overflow/sticky/stacking findings, on a CLS that both exceeds `--max-cls` and regressed by `>= 0.05`, and — with `--check-a11y` — on new touch-target/contrast findings. The agent output gains a `## BASELINE` section and stderr gets a one-line `Baseline PASS|FAIL` summary. Programmatic equivalent: `compareWithBaseline(parseBaselineReports(json), reports, { maxCls, failOn })`.

**GitHub annotations (v1.5):** `--format github` prints `::error` (failing categories), `::warning` (opt-in a11y, non-failing) and `::notice` (latent traps, sub-threshold CLS) workflow commands; React debug sources inside the repo become `file=`/`line=` so annotations land on the PR diff. Output is capped at 50 lines (GitHub's per-job limit). `--pr-comment` embeds an image only when `--screenshot-url` is given (a local `--screenshot` path is mentioned as an artifact name). The CDP fallback (no Playwright installed) requires Node >= 22. The MCP server accepts only http/https URLs unless started with `layout-scan mcp --allow-file-urls`; `--allowed-hosts a,b` restricts hosts.

**Scanning scope:** open shadow roots are traversed (selectors use `host >>> inner`), default `maxDepth` is `200`. Iframes (including same-origin) and closed shadow roots are not scanned; audit iframe documents separately. Stacking traps without an overlapping competitor are reported as `severity: 'low'` (latent) and do not fail CI unless `failOn.latentStacking` is set.


---

## Zero-Dependency MCP Server (`layout-scan mcp`)

Connect Claude Code, Cursor, or Codex directly via stdio JSON-RPC 2.0:

```bash
claude mcp add layout-scan -- npx -y layout-scan mcp --allowed-hosts localhost:3000,127.0.0.1:3000
```

Exposes three MCP tools (all annotated `readOnlyHint: true`, `destructiveHint: false`):
- `audit_url({ url, viewport?: 'mobile' | 'desktop' | 'both' | 'WIDTHxHEIGHT', maxCls?: 0.1, waitForClsMs?: 250, checkA11y?: false, ignore?: string[], maxPerCategory?: 25, allowHttpErrors?: false, screenshot?: false })`: Audits a URL and returns structured root-cause diagnostics.
- `get_layout_snapshot({ url, viewport?, maxCls?, waitForClsMs?, maxPerCategory?: 5, format?: 'text' | 'json', includeRects?: false, checkA11y?: false, ignore?: string[], allowHttpErrors?: false })`: Token-efficient snapshot for small context budgets.
- `get_ci_guard({ targetUrl?: 'http://localhost:3000', maxCls?: 0.1, mode?: 'playwright' | 'snippet' | 'agent-prompt' })`: Returns a tailored Playwright CI guard, dev HUD snippet, or agent prompt.

Cursor / VS Code / other MCP clients:

```json
{ "mcpServers": { "layout-scan": { "command": "npx", "args": ["-y", "layout-scan", "mcp", "--allowed-hosts", "localhost:3000,127.0.0.1:3000"] } } }
```

**Typed results (v1.6, MCP 2025-11-25):** `audit_url` and `get_layout_snapshot` declare an `outputSchema` and return `structuredContent` (`url`, `passed`, `maxCls`, per-viewport `viewport`, `pageUrl`, `clsTotal`, `blockingIssues`, `counts`, plus `warnings`) next to the unchanged text, so agents can branch on `passed` without parsing. `audit_url` lists at most 25 findings per category (`maxPerCategory`) and caps its text at 60,000 characters.

**Screenshots (opt-in):** `audit_url({ url, screenshot: true })` adds an annotated PNG of the first failing viewport. It is refused above 1920x1920 px or 1.5 MB, and costs roughly `width*height/750` image tokens (about 1.4k for 1280x800), so the text report stays the default.

Hardening: restrict targets with `layout-scan mcp --allowed-hosts localhost:3000,127.0.0.1:3000`. Since v1.6, all of the headless browser's traffic is routed through a loopback proxy that refuses unlisted hosts. That covers every frame including cross-site iframes, workers and service workers, `fetch`, WebSockets and every redirect hop. Entries may be `host` or `host:port` (prefer `host:port`: a bare host allows every port, i.e. every local service); wildcards are rejected. The final URL is still re-checked. Refused requests are listed in `warnings`, and the allowlist is name-based. SECURITY.md lists the exact coverage and limits. `file://` needs `--allow-file-urls`, and `waitForClsMs` is capped at 30 s per call. Since v1.6.2 audited pages cannot download files, and on Linux `LAYOUT_SCAN_SANDBOX=1` keeps Chrome's sandbox (recommended for untrusted pages; see SECURITY.md). Since v1.6.1 an unknown `mcp` option (e.g. a misspelled `--allowed-host`) stops the server with exit code 2, repeated `--allowed-hosts` flags are merged, and tool results are marked as page-authored data.

---

## Playwright / Puppeteer CI Guard (`layout-scan/playwright`)

Fail CI automatically on CSS layout regressions — **zero target-app bundle required**:

```ts
import { test } from '@playwright/test';
import { expectNoLayoutBugs } from 'layout-scan/playwright';

test('checkout page has zero CSS layout bugs on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('http://localhost:3000/checkout', { waitUntil: 'networkidle' });

  await expectNoLayoutBugs(page, {
    maxCls: 0.1,
    waitForClsMs: 250,
    failOn: { overflow: true, sticky: true, stacking: true, cls: true },
  });
});
```

Use `auditPageLayout(page, options)` to inspect the raw `LayoutReport` without throwing, `captureAnnotatedScreenshot(page, report, outputPath?, options?)` to generate color-coded numbered PNG screenshots (red `#ef4444` overflow, amber `#f59e0b` sticky blockers, violet `#8b5cf6` stacking traps with `#1`, `#2` badges), and `formatGitHubPrComment(reports, options?)` to build GitHub PR Markdown summaries.

---

## GitHub Actions PR Comment & Annotated Screenshot CI Recipe

Post a live CSS layout summary table, collapsible agent fixes, and an annotated screenshot artifact directly on every Pull Request:

```yaml
name: Layout Scan PR Audit
on:
  pull_request:

jobs:
  layout-audit:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22 # the zero-dependency Chrome fallback needs Node >= 22 (or install playwright)
      - run: npm ci && npm run build
      - name: Start server & audit with PR Markdown + screenshot
        id: scan
        continue-on-error: true
        # GitHub runs `bash -e`: capture the exit code with `|| STATUS=$?` so the report is still
        # written and the server is always stopped by the trap.
        run: |
          npm run start -- --port 3000 &
          SERVER_PID=$!
          trap 'kill $SERVER_PID 2>/dev/null || true' EXIT
          npx wait-on http://localhost:3000
          STATUS=0
          npx layout-scan check http://localhost:3000 \
            --screenshot layout-report.png \
            --pr-comment --output pr-comment.md || STATUS=$?
          exit $STATUS
      - name: Upload Annotated Screenshot
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: layout-scan-screenshot
          path: layout-report.png
      - name: Comment on Pull Request
        if: always()
        uses: actions/github-script@v7
        with:
          script: |
            const fs = require('fs');
            const body = fs.readFileSync('pr-comment.md', 'utf8');
            await github.rest.issues.createComment({
              owner: context.repo.owner,
              repo: context.repo.repo,
              issue_number: context.issue.number,
              body,
            });
      - name: Fail job if layout regressions found
        if: steps.scan.outcome == 'failure'
        run: exit 1
```

Or inside Playwright tests:

```ts
import {
  auditPageLayout,
  captureAnnotatedScreenshot,
  formatGitHubPrComment,
} from 'layout-scan/playwright';

const mobileReport = await auditPageLayout(page);
await captureAnnotatedScreenshot(page, mobileReport, 'artifacts/mobile.png', { fullPage: true });
const prMarkdown = formatGitHubPrComment(mobileReport, {
  url: 'https://staging.example.com',
  maxCls: 0.1,
  screenshotUrl: 'https://ci.example.com/artifacts/mobile.png',
});
```

---

## Interactive Shadow DOM HUD & Shortcuts

`startLayoutScan()` mounts an isolated Shadow DOM HUD (`#layout-scan-hud-root` with `data-layout-scan-ignore="true"`) featuring:
- **Minimize / Expand Shortcut**: Press `Alt+Shift+L` to toggle minimize-to-pill / expand the HUD.
- **Z-Index Inspect**: Live hover crosshair preview -> click to lock dual-highlight SVG connector (trapped element in purple -> trapping ancestor in amber) -> `Escape` to cancel.
- **CLS Visualization**: SVG `<marker>` arrowheads, dashed ghost `previousRect` outlines, and `dx`/`dy` badges (`rAF`-throttled).
- **`WeakRef<Element>` Target Locking**: Passive `scroll` (`capture: true`) and `rAF` highlight repositioning.
- **1-Click Copy for Agent**: `navigator.clipboard.writeText` with `document.execCommand('copy')` fallback.

### Example `formatForAgent(report)` Output

```text
[layout-scan] https://localhost:3000/pricing — 4 issue(s) (CLS: 0.142, Overflow: 1, Sticky: 1, Stacking: 1) | viewport 375x812

## CLS
- score=0.1420 at 640ms | #hero-cta [dx=0px, dy=72px] | React: <HeroCta> (src/components/Hero.tsx:19)
  fix: Reserve explicit width/height or min-height above #hero-cta before content/images load.

## OVERFLOW
- #pricing-table | +48px (right, rect.right=423 > 375) | React: <PricingTable> (src/components/PricingTable.tsx:42)
  fix: Constrain width (max-width: 100%, min-width: 0 on flex/grid item) or fix horizontal offset on #pricing-table.

## BROKEN STICKY
- #toc-sidebar | reason=ancestor-overflow | blocker: #app-shell (overflow: hidden)
  fix: Replace overflow: hidden with overflow: clip (if only clipping visuals) or remove overflow from #app-shell.

## TRAPPED Z-INDEX
- [HIGH] #plan-popover (z-index: 9999) | trapped by #feature-card (transform: translateY(0px), z-index: auto)
  fix: Portal this fixed element to document.body, or remove transform: translateY(0px) from #feature-card (which captures fixed positioning).
```

---

## shadcn v4 Registry Block (`<LayoutScanDev />`)

Install via [`registry/layout-scan-dev.json`](https://github.com/ytahirkose/layout-scan/blob/main/registry/layout-scan-dev.json) or copy into Next.js / React (`'use client'`):

```tsx
import { LayoutScanDev } from '@/components/layout-scan-dev';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html>
      <body>
        {children}
        <LayoutScanDev />
      </body>
    </html>
  );
}
```

---

## Complete API Reference

- `scanLayout(options?)`: Synchronous single-pass audit returning a `LayoutReport` (`WeakMap`-cached, SSR-safe).
- `startLayoutScan(options?)`: Mounts Shadow DOM HUD, observes CLS, watches resize, returns cleanup `() => void`.
- `stopLayoutScan()`: Tears down active HUD and observers.
- `diagnoseStackingContext(el)`: Traces an element's stacking-context ancestor chain and `trappedBy` culprit.
- `findTrappedZIndexElements(root?, maxDepth?, minZIndexThreshold?)`: Default `minZIndexThreshold = 50`; always flags captured `position: fixed`.
- `findBrokenSticky(root?, maxDepth?)`
- `findOverflowElements(root?, tolerance?, maxDepth?)`
- `observeLayoutShifts(onShift, { ignoreSelectors? })` / `computeClsScore(entries)`
- `extractReactSource(el)`: Parses React 19 `_debugStack?.stack` first, falling back to React 18 `_debugSource`.
- `getSelectorPath(el)`: Generates `CSS.escape`-safe selectors with `:nth-of-type(N)` sibling disambiguation.
- `formatForAgent(report, { maxPerCategory? })`: Formats issues into compact agent-ready Markdown (unlimited by default; capped lists end with `- ... and N more`).
- `formatGitHubPrComment(reports, options?)`: Formats single or multi-viewport `LayoutReport`s into GitHub PR Markdown with pass/fail header, summary table, optional `![Layout Scan](screenshotUrl)`, and collapsible `<details>` CSS fixes.
- `formatGitHubAnnotations(reports, { maxCls?, failOn?, srcRoot?, maxAnnotations? })` *(v1.5)*: GitHub Actions `::error`/`::warning`/`::notice` lines.
- `compareWithBaseline(baselines, currents, options?)` / `parseBaselineReports(json)` *(v1.5)*: new-findings-only CI verdict against a saved report.
- `ignoreSelectors: string[]` *(v1.5)* on `scanLayout` / `startLayoutScan` / `auditPageLayout` / `expectNoLayoutBugs` options: skip third-party widgets without editing their markup.
- `layout-scan/playwright`: `auditPageLayout(page, options?)`, `expectNoLayoutBugs(page, options?)`, `captureAnnotatedScreenshot(page, report, outputPath?, options?)`, `formatGitHubPrComment(reports, options?)`, plus `formatGitHubAnnotations`, `compareWithBaseline`, `parseBaselineReports`.

`layout-scan` is **100% SSR-safe** — importing or calling `scanLayout()` / `startLayoutScan()` in Node/Next.js/Remix SSR environments safely no-ops without throwing.
