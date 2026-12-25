# AGENTS.md

`layout-scan` finds the cause of CSS layout bugs: trapped `z-index`, broken `position: sticky`, horizontal overflow, layout shift, small touch targets and low contrast.

## Using it in a project

1. Measure first. Run `npx layout-scan check <url>`, call the MCP tool `get_layout_snapshot` (short) or `audit_url` (full), or use `expectNoLayoutBugs(page)` from `layout-scan/playwright`.
2. Fix the element and property the report names:
   - `## TRAPPED Z-INDEX`: remove the named property from the named ancestor, or render the element in `document.body`. A higher `z-index` does not help.
   - `## BROKEN STICKY`: replace `overflow: hidden` with `overflow: clip`, add an inset such as `top: 0`, or make the parent taller than the sticky element.
   - `## OVERFLOW`: constrain the named element (`max-width: 100%`, or `min-width: 0` in flex and grid). `(content: ...)` means the box fits but its text does not: use `overflow-wrap: anywhere`, or `overflow-x: auto` for `pre`, `code` and `table`. `(page scrolls horizontally ...)` means no element could be blamed: look for negative margins, `100vw` and transforms. Do not put `overflow-x: hidden` on `html` or `body`.
   - `## CLS`: reserve space with `aspect-ratio`, `width`/`height` or `min-height`.
   - `## TOUCH TARGETS`: enlarge the target to 24px (44px on phones) or add space around it.
   - `## CONTRAST`: use the suggested color.
   - `## BASELINE`: only the `+N new` findings come from your change. Do not run `--update-baseline` unless the user accepts the new findings.
3. Skip third-party UI you cannot edit with `--ignore "#widget"`, `ignoreSelectors: ['#widget']` or the MCP argument `ignore: ['#widget']`.
4. Touch targets and contrast fail a check only with `--check-a11y` or `failOn: { touchTargets: true, contrast: true }`.
5. Exit codes: `0` pass, `1` findings, `2` the audit could not run. A warning about a missing `<meta name="viewport">` is a real bug on phones: add the tag.
6. Over MCP, read `structuredContent` (`passed`, `counts`, `blockingIssues`) before the text. Ask for `screenshot: true` only if you need the picture.

## Working on this repository

```bash
npm run verify       # everything below except the e2e tests, plus smoke, versions, publint and attw
npm run typecheck    # tsc --noEmit
npm run lint         # biome check (lint, format, imports); npm run format applies fixes
npm run build        # tsdown (ESM + CJS + d.ts/d.cts + dist/cli.cjs)
npm test             # vitest run: happy-dom, and *.browser.test.ts in the installed Chrome (build first so dist/cli.cjs symlink check tests the package version)
npm run test:e2e     # real-browser CLI/MCP tests against test/fixtures (needs build + local Chrome/Edge; skips otherwise)
node dist/cli.cjs --version
```

- **`src/core/engine/`**: The browser engine, one module per detector (`overflow`, `sticky`, `stacking`, `cls`, `touch-target`, `contrast`) plus shared helpers; `scan.ts` runs them in one pass. `scripts/engine-source.mjs` bundles it at build time (`virtual:layout-scan-engine-source`) for Playwright/CDP, so keep it free of Node and external imports. Go up and down the tree with `getComposedParent` / `getComposedChildren`: they follow slots, as layout and painting do.
- **`src/core/verdict.ts`**: Single source of truth for CI pass/fail (`touchTargets`, `contrast`, and `latentStacking` default to `false` for backwards compatibility).
- **`src/core/agent-snapshot.ts`**: Token-efficient `formatAgentSnapshot(report, options?)` formatter powering MCP `get_layout_snapshot`.
- **`src/core/baseline.ts`**: `compareWithBaseline` / `parseBaselineReports` (new-findings-only verdict built on `diffLayoutReportsByViewport` + `countBlockingIssues`).
- **`src/core/github-annotations.ts`**: `formatGitHubAnnotations` (workflow-command escaping: `%`, CR, LF in data; additionally `:` and `,` in properties).
- **`src/cli.ts`** (entry) and **`src/cli/`** (`browser/`, `mcp/`, arguments, output): `check` CLI + zero-dep stdio MCP server (`audit_url`, `get_layout_snapshot`, `get_ci_guard`). Keep URL policy guards identical on `audit_url` and `get_layout_snapshot` (pre-navigation `checkMcpUrlPolicy`, the browser-wide egress proxy in `src/core/egress-proxy.ts` plus `createRequestGuard` (`src/core/host-allowlist.ts`) via CDP `Fetch` interception — every paused request must be answered — AND post-navigation `checkMcpFinalUrls`), and keep every tool's `annotations` truthful (`readOnlyHint: true`).
- **`src/cli/mcp/protocol.ts`** answers two kinds of clients: those that send their protocol version in `_meta` with every request (`2026-07-28`) and those that start with `initialize` (`2025-11-25` and older). Results for the older ones must stay as they are.
- **Page-controlled text** (React component/file names, selectors) must go through `src/core/text-safety.ts` (`toSingleLine`, `safeReactSource`) before reaching any output format, and a whole report returned by the page through `toTrustedReport` (`src/core/page-audit.ts`), which also checks its shape; URLs that are printed or written go through `redactUrlCredentials`; generated code must embed values with `JSON.stringify`.
- **Public `.d.ts` / `.d.cts` invariant**: Never leak Node-only types (`Buffer`, `BufferEncoding`, `NodeJS.Timeout`) into `src/index.ts`, `src/playwright.ts`, or `src/types.ts`.
