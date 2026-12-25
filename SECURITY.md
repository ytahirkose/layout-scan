# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.8.x` (latest `1.8.0`) | Yes |
| `1.7.x` | Security fixes only |
| `1.6.x` | Security fixes only |
| `< 1.6.0` | No (upgrade to `1.8.x`) |

Runtime support follows `engines` (`node >= 18`). CI runs the unit suite on Node 22, 24 and 26 and a smoke test of the built package on Node 18 and 20. Node 18 and 20 are end-of-life upstream; they stay supported on a best-effort basis until the next major.

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via one of the following channels:
- **GitHub Security Advisories:** https://github.com/ytahirkose/layout-scan/security/advisories/new
- **Email:** ytahirkose@gmail.com

Include the affected `layout-scan` version, reproduction steps, and potential impact. This project has one maintainer. Expect a first answer within a week.

## Security Model & Threat Boundaries

`layout-scan` has **zero runtime dependencies** and runs locally in the browser, Node.js, or CI. Key security controls and operator responsibilities:

### 1. CLI & MCP URL Handling (`layout-scan check` / `layout-scan mcp`)
- **Protocols:** `layout-scan mcp` tools (`audit_url` and `get_layout_snapshot`) accept only `http://` and `https://` URLs by default. Non-HTTP protocols (e.g., `javascript:`, `data:`, `chrome://`) are rejected.
- **Local `file://` URLs:** Disabled by default in the MCP server to prevent arbitrary local file reading through a headless browser. Opt in explicitly only for trusted workflows with `layout-scan mcp --allow-file-urls` (or `LAYOUT_SCAN_MCP_ALLOW_FILE_URLS=1`).
- **Hostname Allowlist (SSRF mitigation):** By default, the MCP server permits any `http`/`https` host reachable from the host machine. When connecting untrusted prompts or agents, restrict target hosts with `layout-scan mcp --allowed-hosts localhost:3000,127.0.0.1:3000` (or `LAYOUT_SCAN_MCP_ALLOWED_HOSTS`). Prefer `host:port` entries for your dev server: a bare `localhost` or `127.0.0.1` lets the audited page reach every local service (databases, admin UIs, the browser's own DevTools port). Entries must be host names (letters, digits, `.`, `-`, `_`), IP addresses or `host:port`; anything else (for example `localhost=x`) fails closed at startup. Passing `--allowed-hosts` with an empty or missing value fails closed at startup. Since `1.6.1` any other unknown `mcp` option (for example a misspelled `--allowed-host`) also stops the server with exit code 2 instead of being ignored, `--allowed-hosts` may be repeated (the lists are merged), and `LAYOUT_SCAN_MCP_ALLOWED_HOSTS` set to separators only (`" , "`) fails closed like an empty flag.
- **Host allowlist enforcement (`1.6.0+`):** with `--allowed-hosts`, every audit launches the headless browser with all network traffic routed through a loopback egress proxy (`--proxy-server=127.0.0.1:<ephemeral>` plus `--proxy-bypass-list=<-loopback>`, so localhost traffic is proxied too). The proxy refuses any host, or any port for `host:port` entries, that is not listed. Because the proxy sits at the browser's network layer, this covers:
  - the page and every frame, including site-isolated cross-site iframes;
  - dedicated, shared and service workers;
  - `fetch`/XHR, beacons, `EventSource`, images and other subresources;
  - `ws:`/`wss:` WebSockets (tunnelled with `CONNECT`);
  - every redirect hop.

  On top of the proxy:
  - **Page targets.** Requests are also intercepted with CDP `Fetch`, so a blocked navigation fails fast with `net::ERR_BLOCKED_BY_CLIENT`. `data:`, `blob:` and `about:` are allowed, `file:` only with `--allow-file-urls`, and other schemes are blocked. Every paused request is answered (fail closed), even if the guard throws.
  - **DNS.** The browser resolves no host names itself (`--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`). This stops DNS prefetch/preconnect lookups for other hosts. Allowed hosts are resolved by the proxy with the OS resolver; `localhost` and `*.localhost` always map to loopback (`127.0.0.1`, then `::1`), as in Chrome. IPv4/IPv6 fallback uses happy-eyeballs.
  - **WebRTC.** It may only use proxied connections (`--webrtc-ip-handling-policy=disable_non_proxied_udp`). STUN/TURN over UDP to any IP:port is therefore not sent; the e2e suite checks this with a UDP listener. TURN over TCP goes through the proxy and is subject to the allowlist. QUIC/HTTP3 and WebTransport are not used for proxied traffic.
  - **Lifetime.** Each upstream connection is private (no shared keep-alive pool). It is closed when the browser side closes, idle tunnels close after 120 s, and every socket is destroyed when the audit ends, so streaming responses (EventSource, HMR) cannot keep the process or the MCP server alive. Hop-by-hop headers are stripped (RFC 9110), and `Host` is always the checked destination.
  - **Visibility.** Refused requests are reported as a warning in the result: a count plus the first few `host:port` values, never paths. Hosts that Chrome itself contacts (`*.google.com`, `*.googleapis.com`, ...) are refused too but may be left out of that count, because page and browser traffic to them cannot always be told apart.

  Entries are compared after WHATWG URL parsing, so `localhost@evil.com`, IDN (punycode) and numeric-IP spellings cannot impersonate an allowed host. Wildcards such as `*.example.com` and URLs are rejected at startup.

  **Limits.**
  - **Name-based.** Entries match host names (or IP literals) as written in the URL. The address an allowed name resolves to is neither pinned nor filtered, so an allowed name that resolves to `127.0.0.1`, `169.254.169.254` or an internal address is reached (DNS rebinding included). List IP addresses instead of names to restrict by address.
  - An entry without a port allows every port on that host. For example, `127.0.0.1` also allows the browser's own DevTools port and any other local service; use `host:port` entries to narrow this.
  - Listing two hosts lets pages on either host use the other.
  - The same switches are applied when Playwright is installed. That path is covered by unit tests, but the real-browser e2e suite exercises only the Chrome/Edge fallback.
  - The allowlist governs the browser only, not other processes on the machine.
- **Redirects:** in addition, the URL each page finally landed on is re-checked after navigation (`1.5.0+`), and the report is discarded on a violation.
- **Resource limits:** MCP `waitForClsMs` is capped at `30000` ms per call (`1.5.0+`; CLI `--wait-cls` at `120000`), viewports are limited to `100`–`10000` px, and `ignore` accepts at most 50 selectors (syntax-checked before a browser starts), so a single tool call cannot hang the stdio server. If the client cancels a call, its browser is stopped. Tool text output is capped at 60,000 characters and the opt-in `screenshot` at 1920×1920 px / 1.5 MB.
- **HTTP error pages (`1.6.0+`):** a main document answering `>= 400` fails the call instead of being audited.

- **Playwright.** layout-scan does not depend on Playwright; it uses the `playwright` / `playwright-core` installed in the current project (resolved from the working directory, so only run `layout-scan` in checkouts you trust). Use Playwright `>= 1.55.1`: older versions' macOS browser reinstall scripts downloaded installers without TLS certificate checks (GHSA-7mvr-c777-76hp / CVE-2025-59288).

### 2. CDP Fallback Hardening
- Zero-dependency local Chrome/Chromium/Edge debugging binds strictly to `127.0.0.1` on an ephemeral port (`--remote-debugging-port=0`) inside a temporary user data directory that is removed when the audit ends. Since `1.6.2` this also holds when the CLI or MCP server is interrupted during an audit (`SIGINT`, `SIGTERM`, `SIGHUP`): the browser is stopped and its profile removed before the process terminates (on `process.exit` it is killed as a last resort). Before, an interrupted audit left an orphaned headless Chrome, with its DevTools port open, and its profile behind. `SIGKILL` of the Node process cannot be handled; the browser then outlives it.
- **Linux sandbox.** On Linux the fallback launches Chrome with `--no-sandbox` by default (as Playwright does), because the sandbox often cannot start in containers and CI. A renderer exploit in an audited page then runs with the invoking user's rights. **Recommended for untrusted pages:** set `LAYOUT_SCAN_SANDBOX=1` (`1.6.2+`). Chrome then keeps its sandbox (the Playwright path gets `chromiumSandbox: true`), and if the sandbox cannot start (unprivileged user namespaces disabled, e.g. by AppArmor, or no SUID `chrome-sandbox` helper) the audit fails with an error naming the variable; it never falls back to running unsandboxed. This opt-in is covered by unit tests of the launch arguments but has not yet been run on a real Linux host. Otherwise audit untrusted sites only inside a container or VM.
- **Time limits.** A page whose `load` event does not fire within 30 s fails the audit (exit code 2; before `1.7.1` the Chrome/Edge fallback audited the unfinished page). The in-page audit fails after `waitForClsMs` + 60 s on both the fallback and the Playwright path. On the fallback every DevTools command also has a 30 s limit. On the Playwright path (`1.6.2+`), whose `page.evaluate` and `page.screenshot` steps have no timeout of their own, opening the page, installing the allowlist and the annotated screenshot are limited to 30 s each, and closing the page and the browser to 10 s each. So a page that blocks its main thread, including one that loops only when the screenshot overlay is added, makes that call fail instead of hanging the CLI or the MCP server; the next MCP call works. If Playwright cannot close its browser within the limit, that browser is left to Playwright's own exit handler. After the fallback browser has exited, layout-scan also closes its end of the browser's stderr pipe, so helper processes that outlive Chrome (crashpad, an updater) cannot keep `check` from exiting (`1.6.2+`). JavaScript dialogs (`alert()`, `confirm()`, `prompt()`) are dismissed on both paths (on the fallback since `1.7.4`; before, a dialog opened on load made the audit fail after 30 s).
- **Downloads (`1.6.2+`).** An audited page cannot write files. The fallback sends `Browser.setDownloadBehavior: deny` for the browser's default context before the first navigation, which also covers popups the page opens. The Playwright path opens pages with `acceptDownloads: false`. Before 1.6.2 a page could save a file (for example `<a download>` clicked on load) into the user's real Downloads folder on the fallback.
- **Interrupted runs.** The Playwright path also stops its browser on `SIGINT`/`SIGTERM`/`SIGHUP` and then terminates (`1.6.2+`; before, Playwright closed the browser but the MCP server kept running). The browser is registered before it is launched, so a signal during the launch waits for it (at most 10 s) and closes it, which removes Playwright's temporary profile and artifacts directories; a launch that never completes is abandoned and Playwright kills it on exit. Once a signal is being handled, queued MCP calls are refused instead of launching another browser. If the MCP client goes away and stdout breaks (`EPIPE`), the server stops any running browser and exits quietly.
- **Residual risk (local port).** While an audit runs on this path, Chrome's DevTools endpoint listens on that random `127.0.0.1` port without authentication. The audited page cannot use it (the `/json` endpoints send no CORS headers, `/json/new` requires `PUT`, and Chrome rejects DevTools WebSocket connections from pages' origins), but any other process or user on the same machine that finds the port during the audit can drive the browser as the invoking user (for example open `file://` URLs). Do not run audits on shared multi-user hosts or shared CI runners you do not trust, or install Playwright, which talks to its browser over a pipe. Switching the fallback to `--remote-debugging-pipe` is planned.
- Returned `webSocketDebuggerUrl` endpoints are verified to match `ws://127.0.0.1:<port>/` or `ws://localhost:<port>/` before connecting.
- In stdio MCP mode, incoming JSON-RPC lines are capped at `10 MiB` to guard against unbounded memory growth.

### 3. DOM, HUD & Markdown Output Safety
- The Shadow DOM HUD (`src/overlay/hud.ts`) and screenshot annotation overlay (`src/core/screenshot-overlay.ts`) construct DOM nodes with `textContent` and `replaceChildren()` — never `innerHTML`.
- `formatGitHubPrComment` validates `screenshotUrl` to `http://`/`https://` (encoding parentheses and angle brackets), strips newlines/backticks from inline metadata, and sizes fenced code blocks dynamically to prevent triple-backtick breakout from attacker-controlled selectors or URLs.
- `formatSarif` keeps `%SRCROOT%`-relative URIs confined to `srcRoot` by rejecting `..` path traversal segments.

- **Page-controlled text (`1.6.0+`, extended in `1.6.1`):** the audit runs in the page's own JavaScript world, and the page can replace globals such as `CSS.escape` or throw arbitrary errors from inside the audit. So the Node side re-sanitizes every string of every report returned by the browser, and (`1.6.1+`) every error message that can quote the page: browser exceptions on the CDP path, Playwright `page.evaluate` errors (message and stack, the error object is kept), MCP tool errors, and everything the CLI writes to stderr. Line breaks and controls (C0/C1 including TAB, CR/LF, ESC/ANSI/OSC sequences and BEL, U+2028/U+2029) become a space. Invisible characters are removed: every format character (`\p{Cf}`: bidi marks, overrides and isolates incl. U+061C, U+200B, U+FEFF, Unicode tag characters U+E0000–U+E007F used for "ASCII smuggling") and every other default-ignorable code point (variation selectors incl. U+E0100–U+E01EF, Hangul fillers, U+034F, ...). Kept: ZWNJ/ZWJ, the emoji presentation selectors U+FE0E/U+FE0F, the three RGI subdivision flags (England, Scotland, Wales; since `1.6.2` any other tag sequence loses its tag characters, because made-up "flags" can carry hidden ASCII), and one ideographic variation selector after a CJK ideograph. The text formatters (agent, snapshot, GitHub annotations, PR comment) strip them again, so reports from other sources are covered too. React component names, file names and line numbers are additionally type-checked and length-limited. Since `1.6.2`, runs of the kept ZWNJ/ZWJ/U+FE0E/U+FE0F collapse to what real text uses (at most one presentation selector followed by one joiner), so emoji sequences and Persian or Indic text survive while long invisible runs cannot carry hidden bits. A hostile page therefore cannot forge `::error` workflow commands, inject extra lines into an agent's context, or send terminal escape sequences to a developer's terminal or CI log, and it can no longer hide whole messages in invisible characters. A residual channel of about a bit or two per visible character (choosing between ZWNJ, ZWJ or nothing between letters) remains; it needs a cooperating decoder and is not readable text. MCP error messages carry only the first line of a browser exception. Reports written to stdout as JSON are left byte-exact (their strings are already sanitized).
- **Hardening in `1.7.0`.** The legacy `##[command]` workflow syntax, which the Actions runner accepts anywhere in a line, is broken up like `::command`. A report from the page must have the expected shape (numbers are numbers), so page text cannot reach the unescaped cells of the PR comment. Every page string is capped at 4,096 characters, and the 60,000-character cap also covers JSON snapshots.
- **URL credentials (`1.7.0+`).** `user:password@` in the audited URL is used for the request only; it is removed from reports, baselines, PR comments, MCP results and error messages.
- **`file://` with a host (`1.7.0+`).** `file://server/share` or `file:////server/share` (a UNC path on Windows) is refused by the MCP server even with `--allow-file-urls`.
- **Prompt injection.** Selectors, React component names, URLs and text samples in a report are authored by the audited page. A hostile page can still put readable instructions into an `id` or class name. The `audit_url` and `get_layout_snapshot` tool descriptions tell the model to treat them as data, not instructions (`1.6.1+`), but MCP clients should keep treating tool output as untrusted and keep human approval for consequential actions.
- `get_ci_guard` embeds the target URL with `JSON.stringify` after validating it as an http(s)/file URL, so generated test code cannot be broken out of.

### 4. Browser Evaluation Engine
- In-page Playwright/CDP audits execute a build-time bundled IIFE of `src/core/engine/` (`virtual:layout-scan-engine-source`) serialized with `JSON.stringify` arguments; no untrusted strings are concatenated into executable JS.
- Only read-only geometry, computed style, text sample, and React fiber metadata are inspected. `layout-scan` never transmits telemetry or page data to any external server.

## Release integrity

Releases are built and published by GitHub Actions (`.github/workflows/release.yml`) with npm trusted publishing (OIDC), without an npm token; see `RELEASING.md`. Such a version has a provenance attestation, which `npm audit signatures` verifies. Versions up to `1.7.2` were published from a maintainer's machine and have none.
