# AGENTS.md — AI Coding Agent Guide for `layout-scan`

This package provides deterministic CSS geometry, CLS, and WCAG touch-target/contrast diagnostics so AI coding agents stop guessing CSS hacks (`z-[99999]`, `overflow-x: hidden` on `body`, arbitrary `!important` overrides).

## Core Rules for Agents

1. **Never guess CSS fixes blindly.** Inspect the root cause with `npx layout-scan check <url>`, `layout-scan` MCP (`get_layout_snapshot` for low token budget, `audit_url` for full diagnostics), or `layout-scan/playwright`.
2. **Use `expectNoLayoutBugs(page)` in Playwright tests** across mobile (`375x812`) and desktop (`1280x800`) viewports after UI changes. Pass `failOn: { touchTargets: true, contrast: true }` (or CLI `--check-a11y`) to enforce WCAG gates.
3. **Read diagnostic sections directly**:
   - `## TRAPPED Z-INDEX`: Look at `trapped by <selector> (<property>: <value>)`. Remove/relocate that stacking-context trigger (`transform`, `opacity < 1`, `backdrop-filter`, `isolation: isolate`, `contain`, `will-change`, low `z-index`) OR portal the floating element to `document.body`.
   - `## BROKEN STICKY`: Replace `overflow: hidden` with `overflow: clip`, add an explicit inset (`top: 0`), or ensure parent size exceeds sticky size along the active axis.
   - `## OVERFLOW`: Fix the overflowing child (`max-width: 100%`, `min-width: 0` on flex/grid children). `(content: ...)` lines mean the box fits but its text does not: add `overflow-wrap: anywhere` (long URLs/words) or `overflow-x: auto` (`pre`, `code`, `table`). `(page scrolls horizontally ...)` means no element could be blamed: look for negative margins, `100vw` widths or transforms. Never put `overflow-x: hidden` on `html`/`body` as a band-aid.
   - `## CLS`: Reserve explicit dimensions (`aspect-ratio`, `width`/`height`, or `min-height`) above shifted elements.
   - `## TOUCH TARGETS`: Enlarge targets `< 24px` (WCAG 2.2 AA error) / `< 44px` (mobile/tablet default warning) via `min-width`/`min-height` or padding, and separate crowded interactive neighbors (WCAG 2.5.8 spacing: a 24px-diameter circle centred on each undersized target must not intersect another target or its circle).
   - `## CONTRAST`: Apply the emitted deterministic `suggestedColor` hex value (meets `4.5:1` normal / `3:1` large text against composited ancestor backgrounds).
   - `## BASELINE` (CLI `--baseline`): only the `+N new` findings are yours to fix; persisting ones predate your change. Never run `--update-baseline` to make CI green unless the user explicitly accepts the new findings.
4. **Third-party UI you cannot edit** (chat widgets, ads, consent banners): pass `ignoreSelectors: ['#widget']` / CLI `--ignore "#widget"` / MCP `ignore: ['#widget']` instead of hiding it with CSS.
5. **Custom device sizes**: CLI `--viewport 390x844,768x1024`, MCP `viewport: "390x844"`.
6. **Exit codes**: `0` pass, `1` layout findings, `2` the audit could not run (bad flag, navigation error, HTTP >= 400 page — pass `--allow-http-errors` only if auditing an error page is intended). A `## WARNINGS` line about a missing `<meta name="viewport">` is a real mobile bug: add the tag.
7. **Prefer text over screenshots**: MCP results carry `structuredContent` (`passed`, per-viewport `counts`, `blockingIssues`); branch on it instead of parsing text. Request `audit_url` `screenshot: true` only when a picture is really needed (about 1.4k image tokens at 1280x800).

## Repo Commands & Architecture

```bash
npm run verify       # everything below except the e2e tests, plus smoke, versions, publint and attw
npm run typecheck    # tsc --noEmit
npm run lint         # biome check (lint, format, imports); npm run format applies fixes
npm run build        # tsdown (ESM + CJS + d.ts/d.cts + dist/cli.cjs)
npm test             # vitest run: happy-dom, and *.browser.test.ts in the installed Chrome (build first so dist/cli.cjs symlink check tests the package version)
npm run test:e2e     # real-browser CLI/MCP tests against test/fixtures (needs build + local Chrome/Edge; skips otherwise)
node dist/cli.cjs --version
```

- **`src/core/engine/`**: The browser engine, one module per detector (`overflow`, `sticky`, `stacking`, `cls`, `touch-target`, `contrast`) plus shared helpers; `scan.ts` runs them in one pass. `scripts/engine-source.mjs` bundles it at build time (`virtual:layout-scan-engine-source`) for Playwright/CDP, so keep it free of Node and external imports.
- **`src/core/verdict.ts`**: Single source of truth for CI pass/fail (`touchTargets`, `contrast`, and `latentStacking` default to `false` for backwards compatibility).
- **`src/core/agent-snapshot.ts`**: Token-efficient `formatAgentSnapshot(report, options?)` formatter powering MCP `get_layout_snapshot`.
- **`src/core/baseline.ts`**: `compareWithBaseline` / `parseBaselineReports` (new-findings-only verdict built on `diffLayoutReportsByViewport` + `countBlockingIssues`).
- **`src/core/github-annotations.ts`**: `formatGitHubAnnotations` (workflow-command escaping: `%`, CR, LF in data; additionally `:` and `,` in properties).
- **`src/cli.ts`** (entry) and **`src/cli/`** (`browser/`, `mcp/`, arguments, output): `check` CLI + zero-dep stdio MCP server (`audit_url`, `get_layout_snapshot`, `get_ci_guard`). Keep URL policy guards identical on `audit_url` and `get_layout_snapshot` (pre-navigation `checkMcpUrlPolicy`, the browser-wide egress proxy in `src/core/egress-proxy.ts` plus `createRequestGuard` (`src/core/host-allowlist.ts`) via CDP `Fetch` interception — every paused request must be answered — AND post-navigation `checkMcpFinalUrls`), and keep every tool's `annotations` truthful (`readOnlyHint: true`).
- **Page-controlled text** (React component/file names, selectors) must go through `src/core/text-safety.ts` (`toSingleLine`, `safeReactSource`) before reaching any output format, and a whole report returned by the page through `toTrustedReport` (`src/core/page-audit.ts`), which also checks its shape; URLs that are printed or written go through `redactUrlCredentials`; generated code must embed values with `JSON.stringify`.
- **Public `.d.ts` / `.d.cts` invariant**: Never leak Node-only types (`Buffer`, `BufferEncoding`, `NodeJS.Timeout`) into `src/index.ts`, `src/playwright.ts`, or `src/types.ts`.
