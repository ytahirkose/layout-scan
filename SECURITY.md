# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.6.x` | Yes |
| `1.5.x` | Security fixes only |
| `< 1.5.0` | No (upgrade to `1.6.x`) |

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
- **Hostname Allowlist (SSRF mitigation):** By default, the MCP server permits any `http`/`https` host reachable from the host machine. When connecting untrusted prompts or agents, restrict target hosts with `layout-scan mcp --allowed-hosts localhost,127.0.0.1` (or `LAYOUT_SCAN_MCP_ALLOWED_HOSTS`). Passing `--allowed-hosts` with an empty or missing value fails closed at startup.
- **Network-level allowlist (`1.6.0+`):** with `--allowed-hosts`, every request the page makes is intercepted (CDP `Fetch` domain) and requests to non-listed hosts are failed with `BlockedByClient` **before they are sent**: redirect hops, iframes, subresources and `fetch`/XHR. WebSocket handshakes are blocked by an in-page guard installed before page scripts run (best effort: it cannot cover out-of-process workers). Hosts are compared after WHATWG URL parsing, so `localhost@evil.com`, IDN (punycode) and numeric-IP spellings cannot impersonate an allowed host; `data:`, `blob:` and `about:` URLs are allowed, `file:` only with `--allow-file-urls`, every other scheme is blocked. Every paused request is answered (fail closed) even if the guard throws, so pages cannot hang the server.
- **Redirects:** in addition, the URL each page finally landed on is re-checked after navigation (`1.5.0+`) and the report is discarded on a violation.
- **Resource limits:** MCP `waitForClsMs` is capped at `30000` ms per call (`1.5.0+`; CLI `--wait-cls` at `120000`), viewports are limited to `100`–`10000` px, and `ignore` accepts at most 50 selectors (syntax-checked before a browser starts), so a single tool call cannot hang the stdio server. Tool text output is capped at 60,000 characters and the opt-in `screenshot` at 1920×1920 px / 1.5 MB.
- **HTTP error pages (`1.6.0+`):** a main document answering `>= 400` fails the call instead of being audited.

### 2. CDP Fallback Hardening
- Zero-dependency local Chrome/Chromium/Edge debugging binds strictly to `127.0.0.1` on an ephemeral port (`--remote-debugging-port=0`) inside a temporary user data directory removed on exit.
- Returned `webSocketDebuggerUrl` endpoints are verified to match `ws://127.0.0.1:<port>/` or `ws://localhost:<port>/` before connecting.
- In stdio MCP mode, incoming JSON-RPC lines are capped at `10 MiB` to guard against unbounded memory growth.

### 3. DOM, HUD & Markdown Output Safety
- The Shadow DOM HUD (`src/overlay/hud.ts`) and screenshot annotation overlay (`src/core/screenshot-overlay.ts`) construct DOM nodes with `textContent` and `replaceChildren()` — never `innerHTML`.
- `formatGitHubPrComment` validates `screenshotUrl` to `http://`/`https://` (encoding parentheses and angle brackets), strips newlines/backticks from inline metadata, and sizes fenced code blocks dynamically to prevent triple-backtick breakout from attacker-controlled selectors or URLs.
- `formatSarif` keeps `%SRCROOT%`-relative URIs confined to `srcRoot` by rejecting `..` path traversal segments.

- **Page-controlled text (`1.6.0+`):** React component names, file names and line numbers read from the page are type-checked, length-limited and stripped of control/line-separator characters before they reach agent text, snapshots, SARIF, GitHub annotations or PR comments, so a hostile page cannot forge `::error` workflow commands or inject extra lines into an agent's context. MCP error messages carry only the first line of a browser exception.
- `get_ci_guard` embeds the target URL with `JSON.stringify` after validating it as an http(s)/file URL, so generated test code cannot be broken out of.

### 4. Browser Evaluation Engine
- In-page Playwright/CDP audits execute a build-time bundled IIFE of `src/core/engine.ts` (`virtual:layout-scan-engine-source`) serialized with `JSON.stringify` arguments; no untrusted strings are concatenated into executable JS.
- Only read-only geometry, computed style, text sample, and React fiber metadata are inspected. `layout-scan` never transmits telemetry or page data to any external server.
