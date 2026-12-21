# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.5.x` | Yes |
| `1.4.x` | Security fixes only |
| `< 1.4.0` | No (upgrade to `1.5.x`) |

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
- **Redirects:** URL policy checks validate the requested URL before navigation. Since `1.5.0`, the server also re-checks the URL each page finally landed on (after HTTP/JS redirects) against `--allowed-hosts` and the `file://` policy and **discards the report** on a violation, so an allowlisted page redirecting to another host (e.g. a cloud metadata IP) cannot leak that page's diagnostics to the agent. The redirected request itself is still made by headless Chromium; block it at the network layer if that matters in your environment.
- **Resource limits:** MCP `waitForClsMs` is capped at `30000` ms per call (`1.5.0+`), viewports are limited to `100`–`10000` px, and `ignore` accepts at most 50 selectors, so a single tool call cannot hang the stdio server.

### 2. CDP Fallback Hardening
- Zero-dependency local Chrome/Chromium/Edge debugging binds strictly to `127.0.0.1` on an ephemeral port (`--remote-debugging-port=0`) inside a temporary user data directory removed on exit.
- Returned `webSocketDebuggerUrl` endpoints are verified to match `ws://127.0.0.1:<port>/` or `ws://localhost:<port>/` before connecting.
- In stdio MCP mode, incoming JSON-RPC lines are capped at `10 MiB` to guard against unbounded memory growth.

### 3. DOM, HUD & Markdown Output Safety
- The Shadow DOM HUD (`src/overlay/hud.ts`) and screenshot annotation overlay (`src/core/screenshot-overlay.ts`) construct DOM nodes with `textContent` and `replaceChildren()` — never `innerHTML`.
- `formatGitHubPrComment` validates `screenshotUrl` to `http://`/`https://` (encoding parentheses and angle brackets), strips newlines/backticks from inline metadata, and sizes fenced code blocks dynamically to prevent triple-backtick breakout from attacker-controlled selectors or URLs.
- `formatSarif` keeps `%SRCROOT%`-relative URIs confined to `srcRoot` by rejecting `..` path traversal segments.

### 4. Browser Evaluation Engine
- In-page Playwright/CDP audits execute a build-time bundled IIFE of `src/core/engine.ts` (`virtual:layout-scan-engine-source`) serialized with `JSON.stringify` arguments; no untrusted strings are concatenated into executable JS.
- Only read-only geometry, computed style, text sample, and React fiber metadata are inspected. `layout-scan` never transmits telemetry or page data to any external server.
