# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.8.0] - 2026-12-25

### Added
- The MCP server supports protocol `2026-07-28`, including `server/discover`. Clients that start with `initialize` get the same answers as before.
- The MCP server answers `tools/list` and `ping` while an audit runs, and stops an audit when the client cancels it.

### Fixed
- Content in the slots of web components is judged by the component it is rendered in. Before, slides in a carousel component were reported as overflow, text in a card component was compared with the wrong background, and a sticky or `z-index` blocker inside the component was missed.
- Sticky elements in a scroll container whose content currently fits are no longer reported, for example the first column of a table in an `overflow-x: auto` wrapper on a wide screen.
- Text over an image or layer that is not its ancestor is no longer reported as low contrast. Its background cannot be known from CSS.
- An empty decorative box that reaches past the left edge is no longer reported as overflow.
- Content that is too wide inside an open popover is reported even if the popover is written inside a clipped, transformed element.
- `localhost:3000?tab=1` works as a URL, and `my-host:3000` gets the hint about the missing scheme.
- The Docker image builds again.

### Documentation
- Rewrote the README, the guide and the agent skill in plainer language. The GitHub Actions example uses current action versions.

## [1.7.6] - 2026-12-25

### Documentation
- Streamlined `README.md` for concise scannability.

## [1.7.5] - 2026-12-25

### Fixed
- Discard trailing bytes of oversized (>10 MiB) MCP stdio lines until newline using UTF-8 byte length.
- Bound the DevTools stderr buffer to a 64 KiB sliding tail in `waitForDevToolsPort`.
- Account for `window.scrollX` when ignoring wide elements in `inspectDocumentOverflow`.
- Added request timeouts for CDP `/json/new` (10 s) and `/json/close` (5 s), `--ignore-scripts` in `deploy-demo.yml`, and simplified `README.md`.

## [1.7.4] - 2026-12-25

### Fixed
- **A page that opens `alert()`, `confirm()` or `prompt()` could not be audited without Playwright.** The dialog blocked the page and the audit failed after 30 s. The Chrome/Edge fallback now dismisses dialogs (`confirm()` returns `false`, `prompt()` returns `null`), as Playwright does.

### Performance
- `formatGitHubPrComment()` no longer takes seconds for a very long `url` that is not a valid URL. The same applies to very long `srcRoot` values and selectors.

## [1.7.3] - 2026-12-25

### Fixed
- An audit on a busy machine could fail with "Timed out waiting for headless browser". Chrome now has 30 s to start instead of 12 s.

### Changed
- The files are minified: 228 kB instead of 317 kB to download. The engine and the CLI are split into modules. No change in findings or API.
- SECURITY.md said that releases have a provenance attestation. Those up to 1.7.2 do not, because they were published from a maintainer's machine; the release workflow now publishes with it.

## [1.7.2] - 2026-12-24

### Fixed
- **Apps that render after the `load` event passed with "0 issues"** because the audit ran on the still empty page (code loaded with a dynamic `import()`, data fetched before the first render). The CLI and the MCP tools now also wait until the network has been idle for 500 ms, for at most 5 s. Pages that keep polling or streaming are audited after 5 s, with a warning. Such apps can get findings they did not get before; each viewport takes about half a second longer.
- The audit no longer makes Chrome print "Deprecated API for given entry type" in the console of the audited page.
- The live HUD was wider than the space it had on phones and was cut off on the left.

## [1.7.1] - 2026-12-24

Findings marked **new** can appear on pages that pass today.

### Security
- URL passwords could still reach three error messages: with an apostrophe in the password, in a URL that cannot be parsed, and as an unexpected extra CLI argument.
- `file:////server/share` is refused like `file://server/share`.
- Azure Pipelines `##vso[...]` commands from a page are broken up like `##[...]`.
- Every field of a report returned by the page is checked against its type; a report that does not match is rejected.

### Fixed
- **A page that never finished loading passed** with "0 issues" when Playwright was not installed. The audit now fails with exit code 2 after 30 s (**new**).
- **1.7.0 regression:** `stackingChain[].zIndex` was `0` in JSON output instead of the CSS value (`"auto"`, `"10"`).
- **Open dialogs and popovers** are in the top layer: ancestors no longer count as trapping, capturing or fading their content.
- **Invisible overlays** (`opacity: 0`) no longer count as covering an element.
- `contain`, `content-visibility` and `will-change: transform` are ignored on inline elements, and containment on table rows, where they do nothing. The same goes for every property on `display: contents`; traps behind such a wrapper are found (**new**).
- Content clipped by `contain: paint` or `content-visibility` is no longer reported as overflow, nor is content of a wide `<body>` with `overflow-x: hidden`, or a drawer parked past the left edge of a right-to-left page.
- A sticky element that fills a parent which scrolls itself is no longer reported as "no scroll room".
- Touch targets: only the control that a label activates gets the label's area (**new**), hidden or click-through children of a link do not count (**new**), and images nested deeper in a link do.
- Contrast: the opacity of `<body>` does not fade a `<body>` background that covers the page canvas.
- `will-change: contain`, `offset-path` and `position` are recognized (**new**).

### Changed
- The browser engine is bundled with Rolldown, so esbuild is no longer a development dependency. CI builds before the unit tests, which skipped the tests of the built CLI until now.

## [1.7.0] - 2026-12-24

Pages that pass today can get new findings (marked **new**), and some findings disappear. With `--baseline`, review the difference before updating it.

### Security
- **Legacy `##[command]` workflow commands.** The GitHub Actions runner executes them anywhere in a line, so a page could forge annotations or stop command processing through its URL or an id. They are now printed as `## [command]`.
- **URL passwords leaked.** For `check https://user:password@host/`, the password was written to PR comments, JSON, baseline files and error messages. It is now removed everywhere except the request.
- **Markdown injection into the PR comment** through report fields that should be numbers (a page can redefine `clientWidth`). Reports with a wrong shape are now rejected.
- Page strings are capped at 4,096 characters, and MCP JSON snapshots respect the 60,000-character cap (they list fewer findings).
- `file://` URLs with a remote host are refused by the MCP server, `formatDiffForAgent` cleans strings of edited baseline files, and browser lookup no longer considers paths relative to the working directory.

### Fixed
- **Working sticky elements reported as broken:** sticky table headers, and elements in a panel with `overflow-x: hidden; overflow-y: auto`.
- **Closed off-canvas drawers** (`position: fixed; transform: translateX(100%)`) are no longer reported as overflow.
- **`oklch()`, `oklab()`, `lch()`, `lab()`, `color()` and `color-mix()` colors** were treated as transparent backgrounds (false 1:1 contrast, e.g. with Tailwind CSS v4). They are converted now; text in these colors is checked too (**new**). Unknown color spaces are skipped.
- **Large pages timed out:** the stacking check was quadratic. A page with 3,000 stacking contexts took over 60 s and now takes about 2 s.
- **z-index traps caused by an outer stacking context** were reported as latent, or not at all (**new**).
- **Contrast with `opacity`:** backgrounds are faded together with the text (**new**), and `suggestedColor` meets the ratio after the opacity is applied. If no color can, the fix says to raise the opacity.
- `position: fixed` captured by `content-visibility`, `transform-style: preserve-3d` or `offset-path` (**new**).
- An absolutely positioned element that escapes a static `overflow: hidden` wrapper is named as the cause of the overflow instead of `html`.
- Text inside disabled buttons and controls in `<fieldset disabled>` is exempt from contrast checks. Linked images and inputs inside a `<label>` are measured by their full clickable area. Transforms on inline elements, which have no effect, are ignored.
- A lone surrogate in a React file name no longer ends `--format sarif` and `--format github` with "URI malformed".
- The detector functions (`findOverflowElements()`, ...) return `[]` without a DOM instead of throwing.
- The HUD no longer shows its minimized pill below the open panel.

### Changed
- Toolchain: TypeScript 7, Vitest 5, jsdom 31, tsdown (replaces tsup) and Biome (replaces ESLint). The published package still has no dependencies, the same exports and supports Node 18+. Development needs Node 22+.

## [1.6.4] - 2026-12-24

### Fixed
- **Captured `position: fixed` elements were missed when the ancestor had another stacking reason too**, e.g. a sticky header with `backdrop-filter`, or `opacity` plus `transform`. They were reported as latent, or not at all.
- **`body { overflow-x: hidden }` no longer makes every working sticky element fail.** With `overflow: visible` on `html`, the overflow of `body` applies to the viewport.
- **False positives:** `will-change: opacity` (and other values that do not affect fixed elements) is no longer reported as capturing fixed elements, and `container-type` is no longer treated as a stacking context (current browsers do not create one).
- SARIF: findings on different siblings (`li:nth-of-type(1)`, `(2)`, …) in the same viewport are separate results; only the first one was listed.
- With `--allowed-hosts`, response headers above 16 KB no longer fail with 502 (limit now 256 KB, as in Chrome).
- A damaged baseline file gives the baseline error instead of "Cannot read properties of null".

## [1.6.3] - 2026-12-24

### Fixed
- **With `--allowed-hosts`, a malformed response could end the process.** A page resource on an allowed host that answered with an invalid HTTP status (`000`, `099`) threw inside the egress proxy; an MCP server exited and queued calls got no answer. Only that request fails now (502).
- **With `--allowed-hosts`, a response the server cut off stalled the audit for about 25 s.** The proxy now ends it for the browser at once, as without the proxy. The same goes for connections closed without a response.
- The "request(s) to unlisted hosts were refused" warning no longer appears on every run because of Chrome's own background requests (updates, sign-in, `clients2.google.com`, …). They are still refused.

## [1.6.2] - 2026-12-24

### Fixed
- **Interrupted audits no longer leave Chrome running.** On the zero-dependency Chrome/Edge fallback, `SIGINT`, `SIGTERM` or `SIGHUP` sent to `layout-scan check` or `layout-scan mcp` during an audit (Ctrl+C, a CI step timeout, an MCP client stopping the server) used to kill Node only. The headless browser kept running as an orphan with its unauthenticated DevTools port open, and its temporary profile stayed on disk. The browser is now stopped and the profile removed first; then the signal's default behaviour (terminate) applies. The handlers exist only while a browser runs. The same now applies to the Playwright path: Playwright's own signal handlers are turned off, so layout-scan stops the browser and the process terminates (before, `SIGTERM`/`SIGHUP` closed the browser but left `layout-scan mcp` running).
- **The Playwright path no longer hangs on a page that blocks its main thread.** Playwright's `page.evaluate` and `page.screenshot` have no timeout, so a page with an endless loop after `load`, or one that loops only when the screenshot overlay is added (`check --screenshot`, MCP `screenshot: true`), hung `layout-scan check` and every later MCP tool call. The audit now fails after `waitForClsMs` + 60 s (the same limit as the Chrome/Edge fallback); opening the page, installing the allowlist and the screenshot are limited to 30 s each, closing the page and the browser to 10 s each.
- `layout-scan check` on the Chrome/Edge fallback exits after printing its result even when helper processes that outlive Chrome (crashpad, an updater) still hold its stderr pipe. Before, a slow audit (about a minute or more) could leave the CLI running after the result was printed.
- A signal while Playwright is still launching its browser, or with MCP calls queued, no longer leaves `playwright_chromiumdev_profile-*` / `playwright-artifacts-*` directories behind: the browser is registered before the launch and closed once it is up (waiting at most 10 s), and queued calls are refused while the process shuts down. The signal still ends the process.
- Known limit, unchanged: a JavaScript dialog (`alert()`) on load makes the Chrome/Edge fallback reach its 60 s audit limit (exit code 2); the Playwright path dismisses dialogs.
- `layout-scan mcp` exits quietly when its client goes away and stdout breaks (`EPIPE`), after stopping any running browser, instead of crashing with a stack trace.
- Temporary browser profiles are removed with retries (files still locked, e.g. on Windows).

### Security
- **An audited page can no longer download files.** On the Chrome/Edge fallback a page could save a file into the user's real Downloads folder (for example an `<a download>` clicked on load), from `check` or MCP `audit_url`, even with `--allowed-hosts` when the allowed host itself is hostile. Downloads are now denied for the whole browser context (popups included) before the first navigation; the Playwright path sets `acceptDownloads: false`.
- **Opt-in Chrome sandbox on Linux: `LAYOUT_SCAN_SANDBOX=1`.** By default the fallback still launches Chrome with `--no-sandbox` on Linux (unchanged). With the variable set, `--no-sandbox` is dropped (Playwright gets `chromiumSandbox: true`), and if Chrome cannot start its sandbox the audit fails with an error naming the variable; there is no silent unsandboxed retry. Recommended when auditing untrusted pages. Covered by unit tests of the launch arguments; not yet run on a real Linux host.
- Runs of ZWNJ/ZWJ/U+FE0E/U+FE0F in page text collapse to at most one presentation selector plus one joiner, which keeps emoji sequences and Persian/Indic text intact but removes long invisible runs that could encode hidden bits.
- Page-text sanitizer: only the three RGI subdivision flags (England, Scotland, Wales) keep their tag characters. 1.6.1 kept any `U+1F3F4` + tag letters + `U+E007F` sequence, so a page could still hide lowercase ASCII text from a human reviewer as a row of black flags.
- SECURITY.md: documents the Linux `--no-sandbox` default and the `LAYOUT_SCAN_SANDBOX=1` opt-in, downloads, the audit time limits, and that 1.6.1 was also published without provenance; the claim about hidden text is narrowed to what the sanitizer guarantees.

### Changed
- CI: `actions/upload-artifact` v7.0.2 (node24; supersedes the Dependabot PR). The publish `verify` job and the Pages build job no longer restore the shared npm cache, because both build artifacts that get shipped.
- No dependency changes (still zero runtime dependencies).

## [1.6.1] - 2026-12-22

### Behaviour changes
- **`layout-scan mcp` rejects unknown options** with exit code `2` and a usage line. They used to be ignored, so a misspelled `--allowed-host localhost` started a server with no host allowlist at all. Accepted options are `--allow-file-urls` and `--allowed-hosts <list>` / `--allowed-hosts=<list>`. Remove any other argument from your MCP client configuration.

### Security
- `--allowed-hosts` may now be repeated; the lists are merged. Previously only the first flag counted.
- Allowlist entries must be host names (letters, digits, `.`, `-`, `_`), IP addresses or `host:port`. Garbage such as `localhost=x` used to be accepted as a host that never matched; it now fails at startup with exit code `2`.
- `layout-scan mcp --help` / `-h` print the usage and exit `0`.
- Docs now recommend `host:port` allowlist entries (`localhost:3000,127.0.0.1:3000`). A bare host allows every port on it, so the audited page could reach any local service. SECURITY.md also describes the remaining local-port risk of the Chrome/Edge fallback's DevTools port; moving it to `--remote-debugging-pipe` is planned.
- `LAYOUT_SCAN_MCP_ALLOWED_HOSTS` set to separators only (for example `" , "`) now fails closed at startup, like an empty `--allowed-hosts` value. It used to allow every host. Unset or empty still means "no allowlist".
- **Error messages that can quote the audited page are sanitized.** A page can throw arbitrary text from inside the audit. Before this release that text reached CLI stderr and MCP tool errors unchanged: ANSI/OSC escape sequences, bidi overrides and hidden tag characters. Browser exceptions (CDP path), Playwright `page.evaluate` errors (message and stack; the error object and its class are kept), MCP tool and internal errors, and everything the CLI writes to stderr now go through the same sanitizer as report strings. JSON and other reports on stdout stay byte-exact.
- **Invisible characters are removed from page-controlled strings.** This covers every format character (`\p{Cf}`: bidi marks incl. U+061C, U+200B, U+FEFF, Unicode tag characters U+E0000–U+E007F used for "ASCII smuggling") and every other default-ignorable code point (variation selectors incl. the U+E0100–U+E01EF "emoji smuggling" range, Hangul fillers, U+034F, U+180E, ...).
  - They are removed rather than replaced by a space, so `.a\u200Bb` stays one selector. Controls and line separators still become a space.
  - Kept: ZWNJ/ZWJ, U+FE0E/U+FE0F, RGI subdivision flags (e.g. 🏴󠁧󠁢󠁳󠁣󠁴󠁿), and a single ideographic variation selector after a CJK ideograph.
- The `audit_url` and `get_layout_snapshot` tool descriptions now say that selectors, names, URLs and text in the result come from the audited page and are data, not instructions.
- SECURITY.md recommends Playwright `>= 1.55.1` (GHSA-7mvr-c777-76hp: older browser reinstall scripts skipped TLS certificate checks) and notes that Playwright is resolved from the working directory.

### Changed
- `parseMcpArgs()` is exported from the CLI module (internal; used by `layout-scan mcp`).
- CI:
  - Every action is pinned by commit SHA and runs on the node24 action runtime: `actions/checkout` v7.0.1, `actions/setup-node` v7.2.0, `actions/configure-pages` v6.0.0, `actions/upload-pages-artifact` v5.0.1, `actions/deploy-pages` v5.0.1. All checkouts use `persist-credentials: false`, and every job has a timeout.
  - The unit suite runs on Node 20, 22, 24 and 26 (26 is the active LTS). The Node 18 smoke job stays and also checks that an unknown `mcp` option fails.
  - `publint` and `@arethetypeswrong/cli` are pinned to exact versions.
  - The demo deployment builds on Node 24, and only its deploy job holds `pages: write` / `id-token: write`.
  - Dependabot updates npm and GitHub Actions weekly, grouped, with a 7-day cooldown.
- Publishing: the workflow now documents npm trusted publishing (OIDC) as the release path, with `NPM_TOKEN` only as a fallback. See the new `RELEASING.md`.
  - The unprivileged `verify` job installs, tests, builds, packs the tarball and runs the dry run. It has no id-token and no secrets.
  - For a real release, the `publish` job runs in the `npm-publish` environment. It has no checkout, no `npm ci` and no cache. It downloads that tarball, checks its sha512, requires npm >= 11.5.1, and runs `npm publish <tarball> --provenance --ignore-scripts`. No dependency code runs next to the OIDC token.
  - A real publish also checks that the commit is on `main`. If the version is already on npm, the workflow skips with a notice instead of failing.
- Dev dependencies: `typescript-eslint` 8.76.0 and `@types/node` 22.20.8. Every package in the update had been published for at least 7 days. No runtime dependency changes (still zero).

## [1.6.0] - 2026-12-22

### Behaviour changes
Each item below changes a default. The opt-out, where one exists, is listed with it.
- **Exit code `2` when the audit cannot run.** This covers usage errors, navigation failures, HTTP error pages, unreadable baselines and I/O errors. Layout findings still exit `1`, and a pass exits `0`. CI scripts that treated every non-zero code the same need no change. Scripts that tested for `1` specifically should now also handle `2`.
- **HTTP error pages fail the audit.** A main document with status `>= 400` (404/500 pages, auth walls) is no longer audited as if it were the app. It now fails with exit `2`. Opt out with `--allow-http-errors`, MCP `allowHttpErrors: true` or `AuditUrlOptions.allowHttpErrors`.
- **Playwright now emulates mobile like the Chrome fallback.** Viewports narrower than 768px use `isMobile`, `hasTouch` and DPR 1, so `<meta name="viewport">` is honoured. The verdict no longer depends on whether Playwright is installed. Pages without the meta tag now lay out at 980px on mobile, as on real phones, and produce a warning (see Added).
- **New overflow findings.** Text or content that sticks out of a box that itself fits is now reported with `kind: 'content'`. Examples are long URLs, unbreakable words and `<pre>`/`<code>`/`<table>` without `overflow-x: auto`. A horizontally scrolling page with no element to blame is reported as `kind: 'document'` on `html`. Both can newly fail pages that passed under 1.5. Use `ignoreSelectors` / `data-layout-scan-ignore` for intentional cases.
  - Ignored subtrees (`data-layout-scan-ignore`, `--ignore`, `ignoreSelectors`) and invisible descendants (`visibility: hidden`, `opacity: 0`, visually-hidden clipping) never make their ancestors a `content` finding.
  - Right-to-left boxes are measured towards the left edge. Vertical writing modes are skipped rather than guessed.
  - When an invisible element is what makes the page scroll (e.g. a `visibility: hidden` submenu at `left: 100%`), the `document` finding names that element.
  - At most 100 `content` findings are listed per scan.
- **Contrast on dark pages.** Pages that opt into a dark color scheme are now measured against the browser's dark canvas instead of white. Such pages declare it via `color-scheme: dark` or `<meta name="color-scheme" content="dark">`, or via `light dark` when the user prefers dark. Light text on these pages is no longer a false failure.
- **Bounded output for agents.** MCP `audit_url` lists at most 25 findings per category (`maxPerCategory`) and caps its text at 60,000 characters. `--format pr-comment` trims the diagnostics block to stay under GitHub's comment limit (`maxChars`, default 60,000; the summary table is always kept). The `expectNoLayoutBugs` error message lists at most 25 per category. Counts and the pass/fail verdict always use every finding. The CLI `agent` format stays unlimited unless you pass `--max-per-category <n>`.
- **Sourcemaps are no longer published.** The tarball shrank from 566.9 kB to 276.9 kB packed (2.5 MB to 1.1 MB unpacked).

### Security
- **Page-controlled strings are sanitized on the Node side.** The audit runs in the page's own JavaScript world, so a page can replace `CSS.escape` or inject text through its React debug data. A hostile page could previously inject newlines and forge `::error` workflow commands or extra agent instructions. It could also send ANSI/OSC escape sequences to terminals and CI logs.
  - Every string of every report returned by the browser is now stripped of C0/C1 control characters (including ESC, BEL and TAB), U+2028/U+2029 and bidi overrides.
  - The agent, snapshot, GitHub-annotation and PR-comment formatters strip them again.
  - React component names, file names and line numbers are also type-checked and length-limited.
- **`get_ci_guard` code generation** now emits `targetUrl` with `JSON.stringify` and validates it as an http(s)/file URL. A crafted URL can no longer break out of the generated Playwright test (quotes, backticks, `${}`, `</script>`, newlines).
- **`--allowed-hosts` is now enforced for the whole headless browser.** Previously only the first and final URLs were checked. Now all browser traffic goes through a loopback egress proxy that refuses hosts that are not listed. That covers every frame (including site-isolated cross-site iframes), dedicated/shared/service workers, `fetch`, beacons, `EventSource`, WebSockets and every redirect hop.
  - Page requests are also failed early via CDP `Fetch` interception, and every paused request is answered, even if the guard throws.
  - The browser no longer resolves host names itself, and WebRTC is limited to proxied connections, so it sends no STUN/TURN over UDP.
  - Upstream connections are private and closed with the browser side, so streaming responses cannot keep the process alive.
  - Refused requests appear as a warning (count and `host:port`).
  - `localhost` and `*.localhost` resolve to loopback on every OS.
  - The allowlist is name-based: see SECURITY.md.
- `layout-scan mcp` exits once stdin closes and every queued request has been answered. `startMcpStdioServer()` now returns a promise for that moment; it used to return `void`.
  - Hosts are compared after WHATWG URL parsing, so `user@host`, IDN and numeric-IP spellings cannot spoof an allowed host.
  - Entries may be `host` or `host:port`. Wildcards (`*.example.com`) and URLs are rejected at startup instead of silently never matching.
  - SECURITY.md lists the exact coverage and limits. In particular, an entry without a port allows every port on that host.

### Added
- **MCP 2025-11-25** protocol negotiation (2025-06-18, 2025-03-26 and 2024-11-05 are still accepted).
- **Typed MCP results**: `outputSchema` plus `structuredContent` on `audit_url` and `get_layout_snapshot`. The structured result has `url`, `passed`, `maxCls`, and per viewport `viewport`, `pageUrl`, `clsTotal`, `blockingIssues` and `counts`, plus `warnings`. The text content is unchanged. Tool descriptions now start with when to use them.
- **Opt-in MCP screenshot**: `audit_url` with `screenshot: true` returns an annotated PNG of the first failing viewport. It is refused above 1920×1920 px or 1.5 MB, and costs roughly `width*height/750` image tokens (about 1.4k for 1280×800). It is off by default.
- **Viewport-meta warning**: `AuditUrlResult.warnings`, printed as `## WARNINGS` in agent output and on stderr for other formats. It flags mobile audits where the page ignored the requested width.
- **Baseline-aware output formats**:
  - With `--baseline`, `--format pr-comment` shows a "New" column and the baseline verdict.
  - With `--update-baseline`, `--format pr-comment` reads "✅ layout-scan Baseline updated" and marks viewports with findings "📝 Recorded"; it no longer says "Failed" while exiting 0. The library option is `GitHubPrCommentOptions.baselineUpdated`.
  - `--format github` downgrades known findings to `notice`.
  - `--format sarif` sets `baselineState: new | unchanged`.
  - `--format json` keeps exactly the shape it has without `--baseline`: a single report for one viewport, otherwise the `{ url, passed, maxCls, reports }` wrapper. It adds a top-level `baseline` key (`file`, `passed`, `newBlockingIssues`, `perViewport`). `passed` keeps its plain meaning.
  - API: `formatSarif(reports, { baseline })`, `formatGitHubAnnotations(reports, { baseline })`, `formatGitHubPrComment(report, { baseline, maxPerCategory, maxChars })`, and `BaselineVerdict.perViewport`.
- `formatForAgent(report, { maxPerCategory })` (`FormatForAgentOptions`) and CLI `--max-per-category <n>`.
- `OverflowIssue.kind?: 'box' | 'content' | 'document'` (absent means `'box'`).
- `LayoutReport.omittedContentOverflows?: number`. A scan lists at most 100 `kind: 'content'` findings, the largest first. The rest are counted here and shown as an "N more" line in agent and snapshot output.
- `observeLayoutShifts(onShift, { ignoreSelectors })` (`ObserveLayoutShiftsOptions`).
- CLI: `check --help` / `check -h`, and `-o` is documented as the alias of `--output`. A scheme-less argument such as `example.com` or `index.html` is still rejected, but the error now suggests `https://…` or `file:///…`. It is never guessed, so a file name cannot turn into a DNS lookup.
- MCP registry metadata: `mcpName` in package.json and `server.json` in the package.
- `typesVersions`, so `layout-scan/playwright` types resolve under `moduleResolution: node10`.

### Fixed
- **Selector building on large pages**: sibling statistics are now computed once per parent per scan instead of once per element. A list with 1,500 siblings took about 130 s in the regression test before the fix. Real Chrome audits of a 3,000-node fixture dropped from 8.9 s to 1.6 s.
- **Live CLS** (`startLayoutScan`) now honours `ignoreSelectors`. History is capped at 200 entries with an incremental session-window score, and the HUD draws only the last 20 shifts, so long dev sessions no longer slow down.
- **CDP evaluate timeout** now scales with `waitForClsMs`. Long `--wait-cls` values previously timed out at 30 s. `--wait-cls` is capped at 120,000 ms.
- Malformed `--ignore` / MCP `ignore` selectors are rejected before a browser starts by a quote-aware tokenizer, so `[style*="a;b"]` stays valid. The browser remains the final authority and reports anything else in one line. MCP errors carry only the first line of browser exceptions.
- A left-to-right element parked entirely past the left edge (`left: -9999px` skip links, off-screen screen-reader text) is no longer reported as overflow: it neither shows nor makes the page scroll.
- The type declaration build (`tsup --dts`) no longer fails on internal engine types.

### Changed
- CI:
  - Added a real-browser end-to-end job (`npm run test:e2e`: offline fixtures; it skips locally when no Chrome/Edge is found).
  - Added a Node 18 smoke job, which checks the built package, `--help` and MCP `tools/list`, to back `engines: >=18`.
  - Added publint and attw checks.
  - Added a manual-only (`workflow_dispatch`) provenance publish workflow, which defaults to a dry run. A `verify` job (no id-token, no secrets) runs every check. Then a `publish` job, the only one with `id-token: write` and `NPM_TOKEN`, publishes. A real publish runs only from `main` or a `v<version>` tag. It fails if the `version` input or tag differs from package.json, or if that version is already on npm. Actions are pinned by commit SHA.
- Tests read the package version from package.json.

## [1.5.0] - 2026-12-21

### Added
- **Baseline gating** — `compareWithBaseline(baselines, currents, options?)` and `parseBaselineReports(json)` (exported from `layout-scan` and `layout-scan/playwright`), plus CLI `--baseline <file>` / `--update-baseline`. CI fails only on **new** blocking findings versus a saved JSON report (paired by viewport); persisting issues are tolerated, CLS fails only if it both exceeds `maxCls` and regressed. Lets legacy apps adopt layout-scan without fixing every existing issue first.
- **Custom viewports** — CLI `--viewport <WxH>` (repeatable or comma-separated, e.g. `--viewport 390x844,768x1024`) and MCP `viewport: "WIDTHxHEIGHT"`. `ViewportSpec.name` now also accepts `` `${number}x${number}` `` labels; `parseViewportSpec()` is exported from the CLI module.
- **Ignore selectors** — `ignoreSelectors?: string[]` on `LayoutScanOptions` and `PlaywrightAuditOptions` (scanLayout, startLayoutScan, auditPageLayout, expectNoLayoutBugs), CLI `--ignore <selector>` (repeatable), and MCP `ignore: string[]`. Matching elements and their subtrees are skipped like `data-layout-scan-ignore`; invalid selectors throw a descriptive error.
- **GitHub Actions annotations** — `formatGitHubAnnotations(reports, options?)` and CLI `--format github` emit `::error` / `::warning` / `::notice` workflow commands (properly escaped, failing findings first, capped at 50) with repo-relative `file=`/`line=` from React debug sources so findings annotate the PR diff.
- **MCP tool annotations** — every tool now advertises `title` plus `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, and `openWorldHint`, so MCP clients can auto-approve read-only calls. Tool schemas document `viewport` as a pattern and `waitForClsMs` bounds.
- `TouchTargetIssue.spacingException?: boolean`.
- Demo: output-format switcher (full agent output, token-efficient snapshot, GitHub annotations).

### Fixed
- **Touch targets now follow the WCAG 2.2 SC 2.5.8 exceptions** (fewer false "fails AA" errors):
  - *Inline*: links rendered inline inside a sentence (`<p>Read our <a>terms</a>.</p>`, also through `<strong>`/`<em>` wrappers) are no longer reported.
  - *Spacing*: a `< 24px` target whose 24px circle does not intersect another target (or another undersized target's circle) passes AA; it is now `severity: 'warning'` with `spacingException: true` instead of `'error'`. Crowding uses the exact circle test instead of a 24px edge gap.
  - Visually hidden elements (`.sr-only` / `.visually-hidden` skip links: `<= 1x1px`, `clip: rect(0 0 0 0)`, `clip-path: inset(50%)`) are skipped.
- **Contrast** skips visually hidden text and fully transparent glyphs (`color: transparent`) instead of reporting a bogus `1:1` ratio.
- **MCP `--allowed-hosts` redirect bypass** — the policy is re-checked against the URL each page ended on; reports from pages that redirected to a non-allowlisted host (or to `file://` without `--allow-file-urls`) are discarded with an error.
- **MCP hang** — tool-supplied `waitForClsMs` is clamped to `30000` ms.
- **Diff** — the position-insensitive touch-target fingerprint ignores `severity`, so re-classified targets are not reported as new regressions against older baselines.

### Changed
- Dev dependencies: `vitest` 3 → 4 and `esbuild` 0.27 → 0.28, clearing the critical `tinypool` (GHSA-5gmw-xhrv-c9v3, GHSA-85c8-ppgw-ccpr) and `esbuild` dev-server advisories (`npm audit`: 0 vulnerabilities). No runtime dependency changes (still zero).
- CI: `npm ci`, Node 20/22/24 matrix, least-privilege `permissions`, built-CLI smoke test, and `npm pack --dry-run`.

## [1.4.0] - 2026-12-21

### Added
- **Touch Target Size Detector (`src/detectors/touch-target.ts`, `findSmallTouchTargets`)**: Checks visible, enabled, non-`aria-hidden` interactive elements (`button`, `a[href]`, `input:not([type="hidden"])`, `select`, `textarea`, `[role="button"]`, `[role="link"]`, `[tabindex]:not([tabindex="-1"])`) against `minTouchTargetPx` (default `44` on viewports `<= 1024px`, `24` on desktop). Marks `< 24px` as `severity: 'error'` (WCAG 2.2 SC 2.5.8) with crowding/spacing detection against the nearest non-nested interactive neighbor (`< 24px` gap), and `>= 24px && < minTouchTargetPx` as `severity: 'warning'`.
- **WCAG Color Contrast Detector (`src/detectors/contrast.ts`, `findLowContrastElements`)**: Zero-dependency CSS color parser supporting `rgb()`, `rgba()`, modern space-separated `rgb(r g b / a)`, `#rgb`/`#rgba`/`#rrggbb`/`#rrggbbaa`, `transparent`, and all standard CSS Color 4 named colors with ancestor alpha compositing (white `#ffffff` canvas fallback), ancestor `opacity` multiplication, and non-solid `background-image` gradient/image bailout. Checks WCAG 2.1/2.2 AA `4.5:1` (normal text) and `3:1` (large text `>= 24px` or `>= 18.66px` bold) and emits a deterministic hue-preserving compliant `suggestedColor` hex fix.
- **Token-Efficient Agent Layout Snapshot (`formatAgentSnapshot` + MCP `get_layout_snapshot`)**: Compact `'text'` (default) or minified `'json'` summary with severity counts, top `maxPerCategory` issues sorted by severity, selector, concise fix, and React `file:line` without verbose bounding rects unless `includeRects: true`. Registered as `get_layout_snapshot` in `layout-scan mcp` with identical URL policy guards (`--allow-file-urls`, `--allowed-hosts`) as `audit_url`.
- **Opt-In Accessibility CI Gate (`--check-a11y` / `failOn.touchTargets` / `failOn.contrast`)**: Wired `touchTargets` and `contrast` (both optional on `LayoutReport` for 1.3 baseline compatibility) into `scanLayout`, `auditPageLayout`, `formatSarif` (`layout-scan/touch-target`, `layout-scan/contrast`), `formatForAgent`, `formatGitHubPrComment`, `diffLayoutReports`, and `isLayoutReportFailing`. CI failure flags default to `false` for 100% backwards compatibility.
- **Security Policy (`SECURITY.md`)**: Documented supported versions, vulnerability reporting, MCP URL/SSRF/`--allow-file-urls`/`--allowed-hosts` threat model, CDP loopback hardening, and output safety.

### Fixed
- **PR Comment Markdown/URL Hardening (`src/core/pr-comment.ts`)**: Restricted `screenshotUrl` to `http://`/`https://` (escaping parentheses and angle brackets, rejecting `javascript:`/`data:`), sanitized inline code/heading strings against newlines and backticks, and sized code fences dynamically to prevent triple-backtick breakout from untrusted selectors/URLs.
- **CDP & MCP Hardening & Resource Leaks (`src/cli.ts`)**: Validated CDP `webSocketDebuggerUrl` against `127.0.0.1`/`localhost` and expected port; added `close` handler, `waitForEvent` timer cancellation, and `ws.send` try/catch in `SimpleCdpClient`; detached startup `stderr`/`error`/`exit` listeners and capped `stderrBuf` in `auditViaNodeCdp`; waited for child exit (with `SIGKILL` fallback) before removing temp browser profile dirs; capped MCP stdio lines at `10 MiB`; guarded `!Array.isArray(params.arguments)`; failed closed on empty/missing `--allowed-hosts`; tightened `isDirectCliExecution` to match `path.basename`.
- **Engine Accuracy & Edge Cases (`src/core/engine.ts`)**: Replaced regex backtracking in `parseReactDebugStack` with linear `lastIndexOf(':')` parsing; added shadow-host cycle guard in `isIgnoredElement`; supported percentage `opacity` values in `getStackingContextReason`; checked CSS `z-index` applicability and disconnected shadow-tree `compareDocumentPosition` bit in `findStackingCompetitor`; stopped treating `position: fixed` elements as clipped by non-containing-block `overflow-x: hidden` ancestors in `isClippedByAncestor`; guarded `computeClsScore` against non-finite inputs; clamped `waitForClsMs`.
- **SARIF Path Traversal Hardening (`src/core/sarif.ts`)**: Prevented `..` segments from escaping `%SRCROOT%` in `normalizeSourceArtifact`.
- **HUD & Session Cleanup (`src/overlay/hud.ts`, `src/index.ts`)**: Cleared `copyResetTimer` and guarded post-await updates on HUD `destroy()`; reset `resizeTimer` to `null` and broke out of CLS callback loop if `stopLayoutScan()` is called during dispatch.
- **Demo XSS Escape (`demo/index.html`)**: Escaped `"` and `'` in `escapeHtml` and updated demo version references to `v1.4.0`.

## [1.3.1] - 2026-12-14

### Fixed
- **Browser `.d.ts` compatibility:** replaced Node-only `Buffer` in `PageLike.screenshot` return type with `Uint8Array` (which Node's `Buffer` extends), so browser/DOM TypeScript projects without `@types/node` and `skipLibCheck: false` compile cleanly.

## [1.3.0] - 2026-12-13

### Fixed
- **CLI reports on stdout even when the audit fails**: `check --format sarif > results.sarif` / `--pr-comment > pr.md` previously produced empty files exactly when issues were found (the report went to stderr on exit code 1). Reports now always go to stdout; only usage/runtime errors go to stderr; exit code is still `1` on layout bugs. New `--output <file>` flag. `CliResult` gained optional `stream` / `diagnostics` fields and `writeCliResult()` is exported.
- **PR comment screenshot**: the CLI no longer embeds the local `--screenshot` path as a (broken) image. Pass `--screenshot-url <url>` to embed; otherwise the file name is mentioned as an artifact (`GitHubPrCommentOptions.screenshotArtifactName`).
- **PR comment counts**: the summary and `<details>` header count only blocking findings; sub-threshold CLS entries and latent stacking traps are shown as `+N informational` instead of contradicting a "Passed" header.
- **Playwright errors are surfaced**: `check` only falls back to the Chrome/Edge CDP path when Playwright cannot launch; navigation, timeout, and evaluation errors are reported instead of silently re-running the audit.
- **CDP navigation failures** (e.g. `net::ERR_CONNECTION_REFUSED`) now fail the run instead of auditing Chrome's error page.
- **Clear Node < 22 error** for the CDP fallback (missing built-in `WebSocket`), checked before launching a browser.
- **MCP**: `initialize` answers the latest supported protocol version (not the oldest) when the client's version is unknown; non-object JSON-RPC lines return `-32600` and no longer stall all later requests; handler exceptions return `-32603`.
- **SARIF**: React source paths (absolute, `webpack://`, `webpack-internal:///`, Vite dev-server URLs incl. `/@fs/`, Turbopack `[project]/`, `file://`) are normalized to repo-relative URIs with `uriBaseId: "%SRCROOT%"` (`originalUriBaseIds` emitted); every result has `partialFingerprints`; identical findings across viewports are merged (`properties.viewports`, worst level kept). New `FormatSarifOptions`: `srcRoot`, `fallbackArtifactUri`, `dedupeAcrossViewports`. The CLI passes `srcRoot: process.cwd()`.
- **Diff stability**: `diffLayoutReports` matches exact fingerprints first, then `:nth-of-type`/`:nth-child`-insensitive ones, so sibling renumbering is no longer reported as new + resolved. New `viewportMismatch` flag (with a warning in `formatDiffForAgent`) and `diffLayoutReportsByViewport(baselines, currents)`.
- **Screenshot overlay** boxes are positioned relative to the overlay's measured origin, fixing offsets when `<body>`/`<html>` is positioned, has margins, or is transformed; `host >>> inner` shadow selectors are resolved.
- **Browser evaluator robustness**: the in-page audit code is now a build-time IIFE bundle of the engine instead of `createLayoutEngine.toString()` at runtime, so it is unaffected by consumer minifiers/coverage instrumentation; a broken bundle throws a clear error (the previous fallback produced a non-serializable closure).
- **`package.json` exports**: `require` conditions now resolve `.d.cts` typings for every subpath.
- **Docs**: version references updated to 1.2.0; README Quick Start no longer passes `maxCls` to `auditPageLayout` (which ignores it); GUIDE CI example works under `bash -e` (`|| STATUS=$?`, `trap` to stop the server) and uses Node 22.

### Changed
- **Shadow DOM**: open shadow roots are now traversed by all detectors (selectors use `host >>> inner`). Same-origin iframes and closed shadow roots are still not scanned (documented).
- **Default `maxDepth` raised from 50 to 200** (scanLayout, detectors, Playwright, CLI) so deep React trees are not silently truncated.
- **Stacking false positives**: a trapped `z-index` is `severity: 'medium'` (with `competitorSelector`) only when an overlapping element in the enclosing stacking context paints above the trap; otherwise it is reported as `severity: 'low'` (latent, SARIF level `note`, `[LATENT]` in agent output). Latent traps no longer fail `expectNoLayoutBugs`, `layout-scan check`, or PR comments unless `failOn.latentStacking: true`. Captured `position: fixed` stays `high`.
- **MCP `audit_url`** accepts only http/https by default. Opt in to `file://` with `layout-scan mcp --allow-file-urls` (or `LAYOUT_SCAN_MCP_ALLOW_FILE_URLS=1`); restrict hosts with `--allowed-hosts a,b` (or `LAYOUT_SCAN_MCP_ALLOWED_HOSTS`).

### Added
- `isLayoutReportFailing(report, options)` and `countBlockingIssues(report, options)` (exported from `layout-scan` and `layout-scan/playwright`), `LayoutVerdictOptions`, `diffLayoutReportsByViewport`, `LayoutReportSetDiff`.

### Removed
- Unused devDependencies `react`, `react-dom`, `@types/react`, `@types/react-dom`, `@testing-library/react`.

## [1.2.0] - 2026-12-07

### Added
- **Report Regression Diffing (`src/core/diff.ts`)**: Exported `diffLayoutReports(baseline, current, options?)`, `formatDiffForAgent(diff)`, and `LayoutReportDiff` (plus `DiffCategoryResult` and `DiffLayoutReportsOptions`) with stable issue fingerprints across overflow, sticky, and stacking categories, `clsDelta`, `clsRegressed`, `addedCount`, `resolvedCount`, and `hasRegressions`.
- **SARIF 2.1.0 GitHub Code Scanning Export (`src/core/sarif.ts`)**: Exported `formatSarif(reports, options?)` and `SarifLog` conforming to SARIF 2.1.0 (`runs[0].tool.driver` rules `layout-scan/overflow`, `layout-scan/broken-sticky`, `layout-scan/trapped-z-index`, `layout-scan/cls`, React source `physicalLocation` / `logicalLocations` when present or URL fallback, and structured `properties`).
- **CLI `--format` Flag (`layout-scan check`)**: Added `--format <agent|json|pr-comment|sarif>` (including `--format sarif`) cleanly alongside existing `--json` and `--pr-comment` flags and updated `--help` output.

## [1.1.0] - 2026-12-05

### Added
- **GitHub PR Markdown Comment Formatter (`formatGitHubPrComment`)**: Exported from both `layout-scan` and `layout-scan/playwright` (with `GitHubPrCommentOptions`). Generates pass/fail PR status headers, multi-viewport summary tables (`Viewport`, `CLS`, `Overflow`, `Sticky`, `Stacking`, `Status`), optional `![Layout Scan](screenshotUrl)` embeds, and collapsible `<details>` containing `formatForAgent(...)` CSS fixes.
- **Annotated Screenshot Capture (`captureAnnotatedScreenshot`)**: Exported from `layout-scan/playwright` (and extends `PageLike` with optional `screenshot`). Injects numbered (`#1`, `#2`, ...) color-coded overlays for overflow offenders (`#ef4444`), sticky blockers (`#f59e0b`), and stacking traps (`#8b5cf6`), calls `page.screenshot(...)`, and cleans up the overlay afterward (`cleanup !== false`).
- **CLI PR & Screenshot Flags (`layout-scan check`)**: Added `--pr-comment` and `--screenshot <path>` flags to `layout-scan check <url>` (supporting both Playwright and zero-dependency Chrome CDP `Page.captureScreenshot`) plus updated `--help` and `--ci` snippets.
- **Interactive Playground PR Preview (`demo/index.html`)**: Added a **Preview GitHub PR Comment** button and rendered/raw copyable Markdown preview modal driven by live scan reports.

## [1.0.0] - 2026-12-05

### Added
- **Unique Sibling Selector Disambiguation (`getSelectorPath`)**: Appends `:nth-of-type(N)` whenever sibling elements share the same tag and first two class names (e.g. `section.arena:nth-of-type(1)`..`section.arena:nth-of-type(4)`), ensuring `formatForAgent(report)` never emits ambiguous identical selectors.
- **Documentation & Live Playground**: Added [`docs/GUIDE.md`](https://github.com/ytahirkose/layout-scan/blob/main/docs/GUIDE.md), slimmed `README.md`, and upgraded `demo/index.html` with `v1.0.0` homepage (`https://ytahirkose.github.io/layout-scan/`).

### Fixed
- **Playground Scenario 1/3/4 Polish (`demo/index.html`)**: Isolated Scenario 3's overflowing table from Scenario 1/2/4 via `min-width: 0; overflow-x: clip`, positioned Scenario 1's `z-index: 9999` popover directly over `#sibling-navbar` (`right: -120px`) to visibly demonstrate stacking traps, placed an inline **Inject Async Banner (CLS)** trigger + `650ms` delay inside Scenario 4 to clear Chromium's 500ms `hadRecentInput` window for real `> 0.1` CLS shifts, and added `padding-bottom: 150px` on `.shell` so the HUD never obscures content.

## [0.2.0] - 2026-12-05

### Added
- **Live URL CLI Auditor (`layout-scan check <url>`)**: Audits `--mobile` (`375x812`), `--desktop` (`1280x800`), or both via dynamically loaded `playwright` / `playwright-core`, falling back to zero-dependency local Chrome/Chromium/Edge headless over Node CDP (`fetch` + native `WebSocket`), with `--max-cls`, `--wait-cls`, `--json`, and non-zero exit on failures.
- **Zero-Dependency Stdio MCP Server (`layout-scan mcp`)**: Implements JSON-RPC 2.0 (`initialize`, `ping`, `tools/list`, `tools/call`) exposing `audit_url` and `get_ci_guard` tools for Claude Code, Cursor, and Codex.
- **`--bookmarklet` CLI Flag**: Outputs a single-line `javascript:` bookmarklet to toggle the `layout-scan` HUD on any page.
- **React 19 `_debugStack` Source Extraction**: Parses React 19 `_debugStack?.stack` frames first (skipping React internal frames), falling back to React 18 `_debugSource`.
- **Single Shared Browser Evaluator (`src/core/page-audit.ts` & `src/core/engine.ts`)**: Eliminates detector duplication between in-browser scans, `layout-scan/playwright`, and CDP `Runtime.evaluate`, with `CSS.escape` support for Tailwind selectors (`md:w-1/2`).
- **Core Web Vitals Session-Window CLS Scoring (`computeClsScore`)**: Computes max session window CLS (1s gap / 5s max session window) in both `scanLayout` / `startLayoutScan` and `auditPageLayout`.
- **HUD Enhancements**: `WeakRef<Element>` target locking, passive `scroll` (`capture: true`) + `rAF` highlight repositioning, SVG `<marker>` arrowheads + dashed ghost `previousRect` outlines + `dx`/`dy` badges for CLS, Z-Index Inspect live hover crosshair preview + `Escape` cancel + dual-highlight SVG connector (purple target -> amber trap), `Alt+Shift+L` minimize-to-pill toggle, and `document.execCommand('copy')` fallback.
- **Ecosystem Assets**: Added `registry/layout-scan-dev.json` (shadcn v4 registry block), `demo/index.html` ("CSS Nightmare Playground"), `llms-full.txt`, and expanded `llms.txt` + `README.md`.
- **Build & Packaging**: Normalized `package.json` `bin` (`"dist/cli.cjs"`), added `"./llms.txt"` and `"./package.json"` exports, injected `__LAYOUT_SCAN_VERSION__` via `tsup` `define`, and enabled `sourcemap: true`.

### Fixed
- **Real Chromium CLS in Playwright (`src/core/page-audit.ts`)**: Replaced `performance.getEntriesByType('layout-shift')` (which returns `[]` in real Chrome) with an async `PerformanceObserver({ type: 'layout-shift', buffered: true })` promise awaiting double `requestAnimationFrame` + `waitForClsMs` + `takeRecords()`.
- **CLI Symlink Execution (`src/cli.ts`)**: Fixed `isDirectCliExecution` using `require.main === module` and `fs.realpathSync(process.argv[1])` so `npx layout-scan` / `.bin/layout-scan` symlinks execute properly.
- **Broken `position: sticky` False Positives**: Removed `'clip'` from `BLOCKING_OVERFLOW_VALUES`, stopped falsely flagging intentional `overflow: auto|scroll` containers that actually scroll along the sticky axis, checked `hidden` before coerced `auto`, and made `no-scroll-room` sticky-axis aware (`left`/`right` vs `top`/`bottom`).
- **Stacking-Context False Positives**: Exempted CSS Top-Layer elements (`:modal`, `:popover-open`), exempted `#__next` / `#root` / `#app` / `[data-radix-portal]` / `[data-overlay-container]` when only `isolation: isolate` is set, raised default `minZIndexThreshold` from `10` to `50`, and always report `position: fixed` captured by `transform`/`filter`/`backdrop-filter`/`perspective`/`contain`/`will-change` as `severity: 'high'`.
- **Overflow False Positives & Spam**: Accounted for `window.scrollX` when checking left/right overflow, checked `<html>` (`document.documentElement`) for `overflow-x: hidden|clip`, and deduplicated ancestor/descendant overflow spam.
- **Single-Pass `scanLayout` Performance**: Reuses per-scan `WeakMap` style/rect caches and rAF-throttles live CLS updates.

## [0.1.0] - 2026-12-05

### Added
- Full W3C CSS stacking-context analyzer (`getStackingContextReason`, `diagnoseStackingContext`, `findTrappedZIndexElements`) covering 15+ CSS triggers (`transform`, `opacity < 1`, `filter`, `backdrop-filter`, `perspective`, `clip-path`, `mask`, `isolation: isolate`, `mix-blend-mode`, `contain`, `will-change`, flex/grid child + `z-index`, positioned + `z-index`, `fixed`/`sticky`, `container-type`).
- React fiber source extraction (`extractReactSource`) for component names and `_debugSource` file/line locations.
- Broken `position: sticky` detector (`findBrokenSticky`) catching ancestor `overflow` blockers (`hidden`, `clip`, `auto`, `scroll`), missing inset properties, and zero scroll-room containers.
- Mobile horizontal overflow detector (`findOverflowElements`) with clipped-ancestor exclusion to avoid false positives.
- Cumulative Layout Shift (CLS) tracker (`observeLayoutShifts`) using `PerformanceObserver('layout-shift')` with `hadRecentInput` filtering and `dx`/`dy` vector data.
- Isolated Shadow DOM HUD (`startLayoutScan` / `stopLayoutScan`) with click-to-inspect `z-index` trap diagnostics, highlight overlays, and 1-click Copy for Agent.
- Agent-friendly structured diagnostic formatter (`formatForAgent`).
- Self-contained Playwright/Puppeteer CI guard (`layout-scan/playwright`: `auditPageLayout`, `expectNoLayoutBugs`).
- Zero-dependency CLI (`layout-scan --ci`, `--snippet`, `--agent-prompt`).
