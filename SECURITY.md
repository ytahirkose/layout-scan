# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.6.x` (latest `1.6.1`) | Yes |
| `1.5.x` | Security fixes only |
| `< 1.5.0` | No (upgrade to `1.6.x`) |

Runtime support follows `engines` (`node >= 18`). CI runs the unit suite on Node 20, 22, 24 and 26 and a smoke test of the built package on Node 18. Node 18 and 20 are end-of-life upstream; they stay supported on a best-effort basis until the next major.

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via one of the following channels:
- **GitHub Security Advisories:** https://github.com/ytahirkose/layout-scan/security/advisories/new
- **Email:** ytahirkose@gmail.com

Include the affected `layout-scan` version, reproduction steps, and potential impact. You will receive an initial response within 72 hours.

## Security Model & Threat Boundaries

`layout-scan` has **zero runtime dependencies** and runs locally in the browser, Node.js, or CI. Key security controls and operator responsibilities:

### 1. CLI & MCP URL Handling (`layout-scan check` / `layout-scan mcp`)
- **Protocols:** `layout-scan mcp` tools (`audit_url` and `get_layout_snapshot`) accept only `http://` and `https://` URLs by default. Non-HTTP protocols (e.g., `javascript:`, `data:`, `chrome://`) are rejected.
- **Local `file://` URLs:** Disabled by default in the MCP server to prevent arbitrary local file reading through a headless browser. Opt in explicitly only for trusted workflows with `layout-scan mcp --allow-file-urls` (or `LAYOUT_SCAN_MCP_ALLOW_FILE_URLS=1`).
- **Hostname Allowlist (SSRF mitigation):** By default, the MCP server permits any `http`/`https` host reachable from the host machine. When connecting untrusted prompts or agents, restrict target hosts with `layout-scan mcp --allowed-hosts localhost,127.0.0.1` (or `LAYOUT_SCAN_MCP_ALLOWED_HOSTS`). Passing `--allowed-hosts` with an empty or missing value fails closed at startup. Since `1.6.1` any other unknown `mcp` option (for example a misspelled `--allowed-host`) also stops the server with exit code 2 instead of being ignored, `--allowed-hosts` may be repeated (the lists are merged), and `LAYOUT_SCAN_MCP_ALLOWED_HOSTS` set to separators only (`" , "`) fails closed like an empty flag.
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
  - **Visibility.** Refused requests are reported as a warning in the result: a count plus the first few `host:port` values, never paths.

  Entries are compared after WHATWG URL parsing, so `localhost@evil.com`, IDN (punycode) and numeric-IP spellings cannot impersonate an allowed host. Wildcards such as `*.example.com` and URLs are rejected at startup.

  **Limits.**
  - **Name-based.** Entries match host names (or IP literals) as written in the URL. The address an allowed name resolves to is neither pinned nor filtered, so an allowed name that resolves to `127.0.0.1`, `169.254.169.254` or an internal address is reached (DNS rebinding included). List IP addresses instead of names to restrict by address.
  - An entry without a port allows every port on that host. For example, `127.0.0.1` also allows the browser's own DevTools port and any other local service; use `host:port` entries to narrow this.
  - Listing two hosts lets pages on either host use the other.
  - The same switches are applied when Playwright is installed. That path is covered by unit tests, but the real-browser e2e suite exercises only the Chrome/Edge fallback.
  - The allowlist governs the browser only, not other processes on the machine.
- **Redirects:** in addition, the URL each page finally landed on is re-checked after navigation (`1.5.0+`), and the report is discarded on a violation.
- **Resource limits:** MCP `waitForClsMs` is capped at `30000` ms per call (`1.5.0+`; CLI `--wait-cls` at `120000`), viewports are limited to `100`–`10000` px, and `ignore` accepts at most 50 selectors (syntax-checked before a browser starts), so a single tool call cannot hang the stdio server. Tool text output is capped at 60,000 characters and the opt-in `screenshot` at 1920×1920 px / 1.5 MB.
- **HTTP error pages (`1.6.0+`):** a main document answering `>= 400` fails the call instead of being audited.

- **Playwright.** layout-scan does not depend on Playwright; it uses the `playwright` / `playwright-core` installed in the current project (resolved from the working directory, so only run `layout-scan` in checkouts you trust). Use Playwright `>= 1.55.1`: older versions' macOS browser reinstall scripts downloaded installers without TLS certificate checks (GHSA-7mvr-c777-76hp / CVE-2025-59288).

### 2. CDP Fallback Hardening
- Zero-dependency local Chrome/Chromium/Edge debugging binds strictly to `127.0.0.1` on an ephemeral port (`--remote-debugging-port=0`) inside a temporary user data directory removed on exit.
- Returned `webSocketDebuggerUrl` endpoints are verified to match `ws://127.0.0.1:<port>/` or `ws://localhost:<port>/` before connecting.
- In stdio MCP mode, incoming JSON-RPC lines are capped at `10 MiB` to guard against unbounded memory growth.

### 3. DOM, HUD & Markdown Output Safety
- The Shadow DOM HUD (`src/overlay/hud.ts`) and screenshot annotation overlay (`src/core/screenshot-overlay.ts`) construct DOM nodes with `textContent` and `replaceChildren()` — never `innerHTML`.
- `formatGitHubPrComment` validates `screenshotUrl` to `http://`/`https://` (encoding parentheses and angle brackets), strips newlines/backticks from inline metadata, and sizes fenced code blocks dynamically to prevent triple-backtick breakout from attacker-controlled selectors or URLs.
- `formatSarif` keeps `%SRCROOT%`-relative URIs confined to `srcRoot` by rejecting `..` path traversal segments.

- **Page-controlled text (`1.6.0+`):** the audit runs in the page's own JavaScript world, and the page can replace globals such as `CSS.escape`. So the Node side re-sanitizes every string of every report returned by the browser. It strips C0/C1 control characters (including TAB, CR/LF, ESC/ANSI/OSC sequences and BEL), U+2028/U+2029, and bidi override/isolate characters. Since `1.6.1` it also strips invisible characters that could hide text from a human reviewer while a model still reads it: Unicode tag characters U+E0000–U+E007F ("ASCII smuggling"), U+061C, U+200B, U+2060–U+2064, U+FEFF and U+FFF9–U+FFFB (ZWNJ/ZWJ are kept). The text formatters (agent, snapshot, GitHub annotations, PR comment) strip them again, so reports from other sources are covered too. React component names, file names and line numbers are additionally type-checked and length-limited. A hostile page therefore cannot forge `::error` workflow commands, inject extra lines into an agent's context, or send terminal escape sequences to a developer's terminal or CI log. MCP error messages carry only the first line of a browser exception.
- **Prompt injection.** Selectors, React component names, URLs and text samples in a report are authored by the audited page. A hostile page can still put readable instructions into an `id` or class name. The `audit_url` and `get_layout_snapshot` tool descriptions tell the model to treat them as data, not instructions (`1.6.1+`), but MCP clients should keep treating tool output as untrusted and keep human approval for consequential actions.
- `get_ci_guard` embeds the target URL with `JSON.stringify` after validating it as an http(s)/file URL, so generated test code cannot be broken out of.

### 4. Browser Evaluation Engine
- In-page Playwright/CDP audits execute a build-time bundled IIFE of `src/core/engine.ts` (`virtual:layout-scan-engine-source`) serialized with `JSON.stringify` arguments; no untrusted strings are concatenated into executable JS.
- Only read-only geometry, computed style, text sample, and React fiber metadata are inspected. `layout-scan` never transmits telemetry or page data to any external server.

## Release integrity

Releases are published from GitHub Actions (`.github/workflows/publish.yml`, manual and dry-run by default) with npm trusted publishing (OIDC) and provenance; see `RELEASING.md`. Verify an installed release with `npm audit signatures`. Releases up to `1.6.0` were published without provenance.
