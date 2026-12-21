import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { formatForAgent } from './core/agent-format';
import { formatAgentSnapshot } from './core/agent-snapshot';
import { compareWithBaseline, parseBaselineReports } from './core/baseline';
import { formatDiffForAgent } from './core/diff';
import { formatGitHubAnnotations } from './core/github-annotations';
import {
  DEFAULT_PAGE_AUDIT_MAX_DEPTH,
  evaluatePageWithPageLike,
  getBrowserAuditExpression,
  type PageAuditInput,
} from './core/page-audit';
import { formatGitHubPrComment } from './core/pr-comment';
import { formatSarif } from './core/sarif';
import { isLayoutReportFailing } from './core/verdict';
import {
  getInjectAnnotationOverlayExpression,
  getRemoveAnnotationOverlayExpression,
} from './core/screenshot-overlay';
import { LAYOUT_SCAN_VERSION } from './core/version';
import { captureAnnotatedScreenshot } from './playwright';
import type { LayoutReport, PageLike } from './types';

export interface ViewportSpec {
  /** `'mobile'` (375x812), `'desktop'` (1280x800), or a custom `'<width>x<height>'` label. */
  name: 'mobile' | 'desktop' | `${number}x${number}`;
  width: number;
  height: number;
}

export interface AuditUrlOptions {
  url: string;
  viewports?: ViewportSpec[];
  maxCls?: number;
  waitForClsMs?: number;
  overflowTolerance?: number;
  minZIndexThreshold?: number;
  maxDepth?: number;
  screenshotPath?: string;
  /** Opt in to failing on WCAG touch-target and color-contrast findings. Defaults to `false`. */
  checkA11y?: boolean;
  /** Extra CSS selectors excluded from every detector (like `data-layout-scan-ignore`). */
  ignoreSelectors?: string[];
}

export interface AuditUrlResult {
  url: string;
  passed: boolean;
  maxCls: number;
  reports: LayoutReport[];
}

export interface CliResult {
  exitCode: number;
  output: string;
  /**
   * Stream `output` belongs on. Reports (agent/json/pr-comment/sarif) always go to `stdout`
   * — even when the audit fails — so `--format sarif > results.sarif` works; usage and runtime
   * errors go to `stderr`. When omitted: `stdout` for exit code 0, `stderr` otherwise.
   */
  stream?: 'stdout' | 'stderr';
  /** Optional diagnostic line(s) for `stderr` printed in addition to `output`. */
  diagnostics?: string;
}

export interface CliRuntimeDeps {
  auditUrl?: (options: AuditUrlOptions) => Promise<AuditUrlResult>;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpServerDeps {
  auditUrl?: (options: AuditUrlOptions) => Promise<AuditUrlResult>;
  /**
   * Allow `file://` URLs in the `audit_url` tool. Defaults to `false` (only http/https), or
   * `true` when started with `layout-scan mcp --allow-file-urls` / `LAYOUT_SCAN_MCP_ALLOW_FILE_URLS=1`.
   */
  allowFileUrls?: boolean;
  /**
   * Optional hostname allowlist for `audit_url` (e.g. `['localhost', '127.0.0.1']`). Empty or
   * omitted = any host. Set via `layout-scan mcp --allowed-hosts a,b` / `LAYOUT_SCAN_MCP_ALLOWED_HOSTS`.
   */
  allowedHosts?: string[];
}

const MOBILE_VIEWPORT: ViewportSpec = { name: 'mobile', width: 375, height: 812 };
const DESKTOP_VIEWPORT: ViewportSpec = { name: 'desktop', width: 1280, height: 800 };

/** Default findings per category listed by the MCP `audit_url` tool. */
const MCP_DEFAULT_MAX_PER_CATEGORY = 25;
/** Hard cap on MCP tool text so one call cannot flood an agent's context window. */
const MCP_MAX_TEXT_CHARS = 60_000;

function capText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const notice = `\n... output truncated (${text.length} chars total); call get_layout_snapshot or lower maxPerCategory for a compact view.`;
  const cut = text.slice(0, Math.max(0, maxChars - notice.length));
  const lastNewline = cut.lastIndexOf('\n');
  return `${lastNewline > 0 ? cut.slice(0, lastNewline) : cut}${notice}`;
}

/** Upper bound for MCP-supplied `waitForClsMs`, so one tool call cannot hang the server. */
const MAX_MCP_WAIT_FOR_CLS_MS = 30_000;
const MIN_VIEWPORT_PX = 100;
const MAX_VIEWPORT_PX = 10_000;

/**
 * Parses a viewport token: `mobile`, `desktop`, or `<width>x<height>` (e.g. `390x844`).
 * Returns `null` for anything else (including sizes outside 100..10000px).
 */
export function parseViewportSpec(raw: string): ViewportSpec | null {
  const token = raw.trim().toLowerCase();
  if (token === 'mobile') return MOBILE_VIEWPORT;
  if (token === 'desktop') return DESKTOP_VIEWPORT;
  const match = /^(\d{3,5})x(\d{3,5})$/.exec(token);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (
    width < MIN_VIEWPORT_PX ||
    height < MIN_VIEWPORT_PX ||
    width > MAX_VIEWPORT_PX ||
    height > MAX_VIEWPORT_PX
  ) {
    return null;
  }
  return { name: `${width}x${height}`, width, height };
}

const SUPPORTED_MCP_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const HELP_TEXT = `layout-scan v${LAYOUT_SCAN_VERSION} — CSS Geometry X-Ray for Humans & AI Agents

Usage:
  npx layout-scan check <url> [--mobile] [--desktop] [--viewport 390x844] [--max-cls 0.1] [--check-a11y]
                       [--ignore <selector>] [--baseline <file> [--update-baseline]]
                       [--format agent|json|pr-comment|sarif|github] [--output <file>]
                       [--screenshot <path>] [--screenshot-url <url>]
  npx layout-scan mcp [--allow-file-urls] [--allowed-hosts <h1,h2>]
  npx layout-scan [options]

Commands:
  check <url>          Audit a live URL via Playwright or local Chrome/Edge CDP (exits 1 on layout bugs)
  mcp                  Start zero-dependency stdio JSON-RPC 2.0 MCP server (tools: audit_url, get_layout_snapshot, get_ci_guard)

Check Options:
  --mobile             Audit mobile viewport (375x812)
  --desktop            Audit desktop viewport (1280x800)
  --viewport <WxH>     Audit a custom viewport, e.g. 390x844 (repeatable or comma-separated;
                       also accepts mobile/desktop). Default: mobile + desktop
  --max-cls <n>        Maximum allowed CLS session score (default: 0.1)
  --wait-cls <ms>      Wait duration after load to observe CLS shifts (default: 250)
  --check-a11y         Fail on WCAG 2.2 touch-target (<24px/<44px) and color-contrast (<4.5:1/<3:1) findings
  --ignore <selector>  Skip elements matching a CSS selector (repeatable), e.g. --ignore "#chat-widget"
  --baseline <file>    Compare with a saved JSON report and fail only on NEW blocking findings
  --update-baseline    Write the current result to --baseline <file> and exit 0
  --format <fmt>       Output format: agent (default), json, pr-comment, sarif, or github
                       (GitHub Actions ::error/::warning annotations)
  --json               Emit machine-readable JSON output
  --pr-comment         Emit GitHub Pull Request Markdown summary comment
  --output <file>      Write the report to <file> instead of stdout (exit code unchanged)
  --screenshot <path>  Capture annotated PNG screenshot highlighting bugs to <path>
  --screenshot-url <u> Public image URL embedded in --pr-comment output (local paths are
                       mentioned as an artifact name instead of a broken image embed)

  The report is always written to stdout (or --output); errors go to stderr. Exit code is 1
  when layout bugs are found (or, with --baseline, when NEW ones appear) and also on usage or
  runtime errors, so use \`... > report.sarif || STATUS=$?\` under \`bash -e\`.

MCP Options:
  --allow-file-urls    Allow file:// URLs in audit_url (default: http/https only)
  --allowed-hosts <l>  Comma-separated hostname allowlist for audit_url (default: any host)

Snippet / Setup Options:
  --snippet            Print 1-line browser / React setup snippet
  --ci                 Print Playwright CI layout guard snippet (expectNoLayoutBugs)
  --agent-prompt       Print system prompt instructions for AI coding agents
  --bookmarklet        Print single-line browser bookmarklet URL
  -v, --version        Show version number
  -h, --help           Show this help message
`;

const SNIPPET_TEXT = `// Add to your app entry (e.g. main.tsx / layout.tsx in development):
import { startLayoutScan } from 'layout-scan';

if (process.env.NODE_ENV === 'development') {
  startLayoutScan();
}
`;

function buildCiSnippet(targetUrl = 'http://localhost:3000', maxCls = 0.1): string {
  // Values are emitted as JSON literals (never spliced into quotes) so a crafted URL cannot
  // break out of the string and inject code into the generated test file.
  const urlLiteral = JSON.stringify(targetUrl);
  const clsLiteral = Number.isFinite(maxCls) && maxCls >= 0 ? String(maxCls) : '0.1';
  return `// playwright.spec.ts — fail CI automatically on CSS layout bugs:
import { test } from '@playwright/test';
import {
  auditPageLayout,
  captureAnnotatedScreenshot,
  expectNoLayoutBugs,
  formatGitHubPrComment,
} from 'layout-scan/playwright';

test('mobile & desktop pages have zero layout bugs', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(${urlLiteral}, { waitUntil: 'networkidle' });

  const report = await auditPageLayout(page, { maxCls: ${clsLiteral} });
  if (report.totalIssues > 0) {
    await captureAnnotatedScreenshot(page, report, 'layout-report.png');
    console.log(formatGitHubPrComment(report, { screenshotUrl: 'layout-report.png' }));
  }

  await expectNoLayoutBugs(page, {
    maxCls: ${clsLiteral},
    failOn: { overflow: true, sticky: true, stacking: true, cls: true },
  });
});
`;
}

const AGENT_PROMPT_TEXT = `# layout-scan Agent Instructions
When diagnosing z-index traps, broken position: sticky, horizontal overflow, or CLS:
1. NEVER guess fixes like adding \`z-[99999]\` or \`overflow-x: hidden\` on \`body\`.
2. Run \`npx layout-scan check <url>\`, \`expectNoLayoutBugs(page)\` from \`layout-scan/playwright\`, or \`scanLayout()\` + \`formatForAgent(report)\`.
3. Read the exact root cause (e.g. ancestor \`transform\`/\`backdrop-filter\`/\`isolation\` creating a stacking context, ancestor \`overflow: hidden\` blocking \`sticky\`, or unclipped overflowing element) and apply the minimal root-cause CSS fix.
4. For broken \`sticky\`, prefer \`overflow: clip\` instead of \`overflow: hidden\`.
5. Exclude third-party widgets with \`--ignore <selector>\` (or \`ignoreSelectors\`) instead of hiding them; with \`--baseline <file>\`, fix only the NEW findings and never regenerate the baseline to make CI pass.
`;

/**
 * Generates a single-line `javascript:` bookmarklet that toggles the `layout-scan` HUD in any page.
 */
export function buildBookmarklet(): string {
  const code = `(()=>{if(window.__layoutScanStop){window.__layoutScanStop();window.__layoutScanStop=null;return;}import('https://esm.sh/layout-scan@${LAYOUT_SCAN_VERSION}').then((m)=>{window.__layoutScanStop=m.startLayoutScan();}).catch((e)=>console.error('[layout-scan]',e));})();`;
  return `javascript:${code}`;
}

function normalizeCheckUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const candidate =
    /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed) || trimmed.startsWith('file://')
      ? trimmed
      : /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(trimmed)
        ? `http://${trimmed}`
        : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid URL "${rawUrl}". Provide a full http:// or https:// URL.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'file:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Use http://, https://, or file://.`);
  }

  return parsed.href;
}

function doesReportFail(
  report: LayoutReport,
  maxCls: number,
  checkA11y = false,
): boolean {
  return isLayoutReportFailing(report, {
    maxCls,
    failOn: checkA11y ? { touchTargets: true, contrast: true } : {},
  });
}

function hasNativeWebSocket(): boolean {
  return typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function';
}

function missingWebSocketMessage(): string {
  const nodeVersion = typeof process !== 'undefined' ? process.versions?.node : 'unknown';
  return `The zero-dependency Chrome/Edge fallback needs a built-in WebSocket (Node >= 22; Node 21 with --experimental-websocket), but this is Node ${nodeVersion}. Either upgrade Node or install Playwright: \`npm i -D playwright && npx playwright install chromium\`.`;
}

interface PlaywrightModuleLike {
  chromium?: {
    launch?: (opts?: Record<string, unknown>) => Promise<{
      newPage: (opts?: Record<string, unknown>) => Promise<
        PageLike & {
          goto: (url: string, opts?: Record<string, unknown>) => Promise<unknown>;
          setViewportSize?: (size: { width: number; height: number }) => Promise<void>;
          close: () => Promise<void>;
        }
      >;
      close: () => Promise<void>;
    }>;
  };
}

async function tryLoadPlaywright(): Promise<PlaywrightModuleLike | null> {
  for (const pkgName of ['playwright', 'playwright-core']) {
    try {
      const cwdRequire = createRequire(path.join(process.cwd(), 'package.json'));
      const resolved = cwdRequire.resolve(pkgName);
      const mod = (await import(pathToFileURL(resolved).href)) as {
        default?: PlaywrightModuleLike;
      } & PlaywrightModuleLike;
      const pw = mod.default ?? mod;
      if (pw?.chromium?.launch) return pw;
    } catch {
      // Fallback to direct module resolution
    }

    try {
      const mod = (await import(pkgName)) as {
        default?: PlaywrightModuleLike;
      } & PlaywrightModuleLike;
      const pw = mod.default ?? mod;
      if (pw?.chromium?.launch) return pw;
    } catch {
      // Try next package
    }
  }
  return null;
}

function findBrowserExecutable(): string | null {
  const envPath =
    process.env.LAYOUT_SCAN_BROWSER_PATH || process.env.CHROME_PATH || '';
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }

  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Arc.app/Contents/MacOS/Arc',
    );
  } else if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? '';
    const progFiles = process.env['ProgramFiles'] ?? 'C:\\Program Files';
    const progFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    candidates.push(
      path.join(progFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(progFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(progFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(progFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
      '/usr/bin/microsoft-edge',
    );
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const binNames =
    process.platform === 'win32'
      ? ['chrome.exe', 'msedge.exe']
      : [
          'google-chrome',
          'google-chrome-stable',
          'chromium',
          'chromium-browser',
          'microsoft-edge',
        ];
  for (const dir of pathDirs) {
    for (const bin of binNames) {
      const full = path.join(dir, bin);
      if (fs.existsSync(full)) return full;
    }
  }

  return null;
}

interface CdpTargetInfo {
  id: string;
  webSocketDebuggerUrl: string;
}

async function createCdpTarget(port: number): Promise<CdpTargetInfo> {
  const endpoint = `http://127.0.0.1:${port}/json/new?about:blank`;
  let res = await fetch(endpoint, { method: 'PUT' });
  if (!res.ok) {
    res = await fetch(endpoint, { method: 'GET' });
  }
  if (!res.ok) {
    throw new Error(`Failed to open CDP page target (HTTP ${res.status}).`);
  }
  const json = (await res.json()) as Partial<CdpTargetInfo>;
  if (!json.id || !json.webSocketDebuggerUrl) {
    throw new Error('CDP target response did not include webSocketDebuggerUrl.');
  }
  let parsedWs: URL;
  try {
    parsedWs = new URL(json.webSocketDebuggerUrl);
  } catch {
    throw new Error('CDP target returned an invalid webSocketDebuggerUrl.');
  }
  if (
    parsedWs.protocol !== 'ws:' ||
    (parsedWs.hostname !== '127.0.0.1' && parsedWs.hostname !== 'localhost') ||
    parsedWs.port !== String(port)
  ) {
    throw new Error(
      `CDP target returned an unexpected WebSocket endpoint (${json.webSocketDebuggerUrl}).`,
    );
  }
  return { id: json.id, webSocketDebuggerUrl: json.webSocketDebuggerUrl };
}

class SimpleCdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  private readonly eventListeners = new Map<string, Set<(params: unknown) => void>>();
  private readonly eventCancelers = new Set<() => void>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as {
          id?: number;
          method?: string;
          params?: unknown;
          result?: unknown;
          error?: { message?: string };
        };
        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) {
              entry.reject(new Error(msg.error.message || 'CDP command error'));
            } else {
              entry.resolve(msg.result);
            }
          }
        } else if (msg.method) {
          const listeners = this.eventListeners.get(msg.method);
          if (listeners) {
            for (const fn of [...listeners]) fn(msg.params);
          }
        }
      } catch {
        // Ignore malformed frame
      }
    });
    ws.addEventListener('close', () => {
      this.cleanupPending('CDP connection closed');
    });
  }

  private cleanupPending(reason: string): void {
    this.closed = true;
    for (const [, entry] of this.pending) {
      entry.reject(new Error(reason));
    }
    this.pending.clear();
    for (const cancel of [...this.eventCancelers]) {
      cancel();
    }
    this.eventCancelers.clear();
  }

  static connect(wsUrl: string): Promise<SimpleCdpClient> {
    const WsCtor = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (typeof WsCtor !== 'function') {
      return Promise.reject(new Error(missingWebSocketMessage()));
    }

    return new Promise((resolve, reject) => {
      const ws = new WsCtor(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error('Timed out connecting to Chrome DevTools WebSocket.'));
      }, 10_000);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new SimpleCdpClient(ws));
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('Failed connecting to Chrome DevTools WebSocket.'));
      });
    });
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error('CDP connection closed'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP call timed out: ${method}`));
      }, 30_000);

      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  waitForEvent(method: string, timeoutMs = 20_000): Promise<void> {
    if (this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const set = this.eventListeners.get(method) ?? new Set();
      this.eventListeners.set(method, set);

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        set.delete(listener);
        this.eventCancelers.delete(finish);
        resolve();
      };

      const listener = () => finish();
      const timer = setTimeout(finish, timeoutMs);
      this.eventCancelers.add(finish);
      set.add(listener);
    });
  }

  close(): void {
    this.cleanupPending('CDP connection closed');
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

function writePngFile(filePath: string, bytes: Uint8Array): void {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, bytes);
}

async function captureCdpAnnotatedScreenshot(
  client: SimpleCdpClient,
  report: LayoutReport,
): Promise<Uint8Array | null> {
  await client.send('Runtime.evaluate', {
    expression: getInjectAnnotationOverlayExpression(report, false),
    returnByValue: true,
  });
  try {
    const shot = await client.send<{ data?: string }>('Page.captureScreenshot', {
      format: 'png',
    });
    if (!shot.data) return null;
    return Buffer.from(shot.data, 'base64');
  } finally {
    await client
      .send('Runtime.evaluate', {
        expression: getRemoveAnnotationOverlayExpression(),
        returnByValue: true,
      })
      .catch(() => undefined);
  }
}

async function auditViaNodeCdp(
  url: string,
  viewports: ViewportSpec[],
  auditInput: PageAuditInput,
  maxCls: number,
  checkA11y: boolean,
  screenshotPath?: string,
): Promise<LayoutReport[]> {
  if (!hasNativeWebSocket()) {
    throw new Error(missingWebSocketMessage());
  }

  const browserBin = findBrowserExecutable();
  if (!browserBin) {
    throw new Error(
      'No headless browser found. Install Playwright (`npm i -D playwright && npx playwright install chromium`) or Chrome/Chromium/Edge, or set `CHROME_PATH`.',
    );
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-scan-cdp-'));
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-default-apps',
    '--disable-sync',
    '--mute-audio',
    '--disable-gpu',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    'about:blank',
  ];

  const child = spawn(browserBin, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  try {
    const cdpPort = await new Promise<number>((resolve, reject) => {
      let stderrBuf = '';
      let settled = false;

      const detach = () => {
        clearTimeout(timer);
        child.stderr.off('data', onData);
        child.off('error', onError);
        child.off('exit', onExit);
      };

      const onData = (chunk: Buffer) => {
        if (settled) return;
        if (stderrBuf.length < 65_536) {
          stderrBuf += chunk.toString('utf8');
        }
        const match = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (match?.[1]) {
          settled = true;
          detach();
          resolve(Number.parseInt(match[1], 10));
        }
      };

      const onError = (err: Error) => {
        if (settled) return;
        settled = true;
        detach();
        reject(err);
      };

      const onExit = (code: number | null) => {
        if (settled) return;
        settled = true;
        detach();
        reject(
          new Error(
            `Headless browser exited early (code ${String(code)}). ${stderrBuf.trim()}`,
          ),
        );
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        detach();
        reject(new Error(`Timed out waiting for headless browser (${browserBin}) DevTools port.`));
      }, 12_000);

      child.stderr.on('data', onData);
      child.once('error', onError);
      child.once('exit', onExit);
    });

    const reports: LayoutReport[] = [];
    const expression = getBrowserAuditExpression(auditInput);
    let capturedScreenshot: Uint8Array | null = null;
    let capturedFromFailure = false;

    for (const vp of viewports) {
      const target = await createCdpTarget(cdpPort);
      const client = await SimpleCdpClient.connect(target.webSocketDebuggerUrl);
      try {
        await client.send('Page.enable');
        await client.send('Runtime.enable');
        await client.send('Emulation.setDeviceMetricsOverride', {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 1,
          mobile: vp.width < 768,
        });

        const loaded = client.waitForEvent('Page.loadEventFired', 25_000);
        const nav = await client.send<{ errorText?: string }>('Page.navigate', { url });
        if (nav?.errorText) {
          // e.g. net::ERR_CONNECTION_REFUSED — never audit Chrome's error page as if it were the app.
          throw new Error(`Navigation to ${url} failed: ${nav.errorText}`);
        }
        await loaded;

        const evalRes = await client.send<{
          result?: { value?: LayoutReport; description?: string };
          exceptionDetails?: { text?: string; exception?: { description?: string } };
        }>('Runtime.evaluate', {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });

        if (evalRes.exceptionDetails) {
          throw new Error(
            evalRes.exceptionDetails.exception?.description ||
              evalRes.exceptionDetails.text ||
              'Failed evaluating layout audit in browser.',
          );
        }

        if (!evalRes.result?.value) {
          throw new Error('Browser evaluation returned an empty layout report.');
        }

        const report = evalRes.result.value;
        if (!report.url || report.url === 'about:blank') {
          report.url = url;
        }
        reports.push(report);

        const failed = doesReportFail(report, maxCls, checkA11y);
        if (
          screenshotPath &&
          (!capturedScreenshot || (!capturedFromFailure && failed))
        ) {
          const bytes = await captureCdpAnnotatedScreenshot(client, report);
          if (bytes) {
            capturedScreenshot = bytes;
            capturedFromFailure = failed;
          }
        }
      } finally {
        client.close();
        await fetch(`http://127.0.0.1:${cdpPort}/json/close/${target.id}`).catch(
          () => undefined,
        );
      }
    }

    if (screenshotPath && capturedScreenshot) {
      writePngFile(screenshotPath, capturedScreenshot);
    }

    return reports;
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 1_000);
        child.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      await exited;
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * Audits a URL using user-installed `playwright` / `playwright-core` if available,
 * falling back cleanly to zero-dependency local Chrome/Chromium/Edge headless via Node CDP.
 */
export async function auditUrlWithBrowser(
  options: AuditUrlOptions,
): Promise<AuditUrlResult> {
  const url = normalizeCheckUrl(options.url);
  const viewports =
    options.viewports && options.viewports.length > 0
      ? options.viewports
      : [MOBILE_VIEWPORT, DESKTOP_VIEWPORT];
  const maxCls = options.maxCls ?? 0.1;
  const checkA11y = options.checkA11y === true;
  const screenshotPath = options.screenshotPath;
  const auditInput: PageAuditInput = {
    overflowTolerance: options.overflowTolerance ?? 1,
    minZIndexThreshold: options.minZIndexThreshold ?? 50,
    maxDepth: options.maxDepth ?? DEFAULT_PAGE_AUDIT_MAX_DEPTH,
    waitForClsMs: options.waitForClsMs ?? 250,
    ...(options.ignoreSelectors && options.ignoreSelectors.length > 0
      ? { ignoreSelectors: [...options.ignoreSelectors] }
      : {}),
  };

  let reports: LayoutReport[] | null = null;
  let capturedScreenshot: Uint8Array | null = null;
  let capturedFromFailure = false;
  const pw = await tryLoadPlaywright();

  if (pw?.chromium?.launch) {
    type LaunchFn = NonNullable<NonNullable<PlaywrightModuleLike['chromium']>['launch']>;
    let browser: Awaited<ReturnType<LaunchFn>> | null = null;
    try {
      browser = await pw.chromium.launch({ headless: true });
    } catch {
      // Playwright is installed but its browser cannot launch (e.g. `playwright-core` without
      // downloaded browsers): fall back to a locally installed Chrome/Edge via CDP.
      browser = null;
    }

    if (browser) {
      try {
        const pwReports: LayoutReport[] = [];
        for (const vp of viewports) {
          const page = await browser.newPage({
            viewport: { width: vp.width, height: vp.height },
          });
          try {
            await page.setViewportSize?.({ width: vp.width, height: vp.height });
            // Navigation / timeout / evaluation errors are real failures: surface them.
            await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
            const report = await evaluatePageWithPageLike(page, auditInput);
            pwReports.push(report);

            const failed = doesReportFail(report, maxCls, checkA11y);
            if (
              screenshotPath &&
              (!capturedScreenshot || (!capturedFromFailure && failed))
            ) {
              const bytes = await captureAnnotatedScreenshot(page, report);
              if (bytes) {
                capturedScreenshot = bytes;
                capturedFromFailure = failed;
              }
            }
          } finally {
            await page.close().catch(() => undefined);
          }
        }
        if (screenshotPath && capturedScreenshot) {
          writePngFile(screenshotPath, capturedScreenshot);
        }
        reports = pwReports;
      } finally {
        await browser.close().catch(() => undefined);
      }
    }
  }

  if (!reports) {
    reports = await auditViaNodeCdp(
      url,
      viewports,
      auditInput,
      maxCls,
      checkA11y,
      screenshotPath,
    );
  }

  const passed = !reports.some((report) => doesReportFail(report, maxCls, checkA11y));
  return { url, passed, maxCls, reports };
}

export type CheckOutputFormat = 'agent' | 'json' | 'pr-comment' | 'sarif' | 'github';

function parseCheckArgs(argv: string[]):
  | {
      ok: true;
      url: string;
      viewports: ViewportSpec[];
      maxCls: number;
      waitForClsMs: number;
      checkA11y: boolean;
      format: CheckOutputFormat;
      json: boolean;
      prComment: boolean;
      screenshotPath?: string;
      screenshotUrl?: string;
      outputPath?: string;
      ignoreSelectors: string[];
      baselinePath?: string;
      updateBaseline: boolean;
      maxPerCategory?: number;
    }
  | { ok: false; error: string } {
  let url: string | undefined;
  let mobile = false;
  let desktop = false;
  let maxCls = 0.1;
  let waitForClsMs = 250;
  let checkA11y = false;
  let format: CheckOutputFormat | undefined;
  let json = false;
  let prComment = false;
  let screenshotPath: string | undefined;
  let screenshotUrl: string | undefined;
  let outputPath: string | undefined;
  const customViewports: ViewportSpec[] = [];
  const ignoreSelectors: string[] = [];
  let baselinePath: string | undefined;
  let updateBaseline = false;
  let maxPerCategory: number | undefined;

  const readValue = (
    arg: string,
    flag: string,
    index: number,
  ): { value: string | undefined; nextIndex: number } => {
    if (arg.startsWith(`${flag}=`)) {
      return { value: arg.slice(flag.length + 1), nextIndex: index };
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      return { value: undefined, nextIndex: index };
    }
    return { value: next, nextIndex: index + 1 };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === '--mobile') {
      mobile = true;
    } else if (arg === '--desktop') {
      desktop = true;
    } else if (arg === '--check-a11y') {
      checkA11y = true;
    } else if (arg === '--json') {
      json = true;
      format = 'json';
    } else if (arg === '--pr-comment') {
      prComment = true;
      format = 'pr-comment';
    } else if (arg === '--format' || arg.startsWith('--format=')) {
      const raw = arg.includes('=')
        ? arg.slice('--format='.length)
        : argv[++i];
      const normalized = raw?.trim();
      if (
        normalized !== 'agent' &&
        normalized !== 'json' &&
        normalized !== 'pr-comment' &&
        normalized !== 'sarif' &&
        normalized !== 'github'
      ) {
        return {
          ok: false,
          error: `Invalid --format value: ${String(raw ?? '')} (expected agent, json, pr-comment, sarif, or github)`,
        };
      }
      format = normalized;
      json = normalized === 'json';
      prComment = normalized === 'pr-comment';
    } else if (arg === '--screenshot-url' || arg.startsWith('--screenshot-url=')) {
      const { value, nextIndex } = readValue(arg, '--screenshot-url', i);
      i = nextIndex;
      if (!value || !value.trim()) {
        return { ok: false, error: 'Missing URL for --screenshot-url.' };
      }
      screenshotUrl = value.trim();
    } else if (arg === '--output' || arg === '-o' || arg.startsWith('--output=')) {
      const { value, nextIndex } = readValue(arg, arg === '-o' ? '-o' : '--output', i);
      i = nextIndex;
      if (!value || !value.trim()) {
        return { ok: false, error: 'Missing file path for --output.' };
      }
      outputPath = value.trim();
    } else if (arg === '--screenshot' || arg.startsWith('--screenshot=')) {
      const raw = arg.includes('=')
        ? arg.slice('--screenshot='.length)
        : argv[++i];
      if (!raw || !raw.trim() || (!arg.includes('=') && raw.startsWith('--'))) {
        return { ok: false, error: 'Missing file path for --screenshot.' };
      }
      screenshotPath = raw.trim();
    } else if (arg === '--max-cls' || arg.startsWith('--max-cls=')) {
      const raw = arg.includes('=') ? arg.slice('--max-cls='.length) : argv[++i];
      const num = Number(raw);
      if (!raw || !Number.isFinite(num) || num < 0) {
        return { ok: false, error: `Invalid --max-cls value: ${String(raw ?? '')}` };
      }
      maxCls = num;
    } else if (arg === '--wait-cls' || arg.startsWith('--wait-cls=')) {
      const raw = arg.includes('=') ? arg.slice('--wait-cls='.length) : argv[++i];
      const num = Number(raw);
      if (!raw || !Number.isFinite(num) || num < 0) {
        return { ok: false, error: `Invalid --wait-cls value: ${String(raw ?? '')}` };
      }
      waitForClsMs = num;
    } else if (arg === '--viewport' || arg.startsWith('--viewport=')) {
      const { value, nextIndex } = readValue(arg, '--viewport', i);
      i = nextIndex;
      const tokens = (value ?? '').split(',').map((t) => t.trim()).filter(Boolean);
      if (tokens.length === 0) {
        return { ok: false, error: 'Missing value for --viewport (e.g. --viewport 390x844).' };
      }
      for (const token of tokens) {
        const spec = parseViewportSpec(token);
        if (!spec) {
          return {
            ok: false,
            error: `Invalid --viewport value: ${token} (expected <width>x<height> between 100 and 10000px, mobile, or desktop)`,
          };
        }
        if (!customViewports.some((v) => v.width === spec.width && v.height === spec.height)) {
          customViewports.push(spec);
        }
      }
    } else if (arg === '--ignore' || arg.startsWith('--ignore=')) {
      const { value, nextIndex } = readValue(arg, '--ignore', i);
      i = nextIndex;
      if (!value || !value.trim()) {
        return { ok: false, error: 'Missing CSS selector for --ignore.' };
      }
      ignoreSelectors.push(value.trim());
    } else if (arg === '--baseline' || arg.startsWith('--baseline=')) {
      const { value, nextIndex } = readValue(arg, '--baseline', i);
      i = nextIndex;
      if (!value || !value.trim()) {
        return { ok: false, error: 'Missing file path for --baseline.' };
      }
      baselinePath = value.trim();
    } else if (arg === '--update-baseline') {
      updateBaseline = true;
    } else if (arg === '--max-per-category' || arg.startsWith('--max-per-category=')) {
      const { value, nextIndex } = readValue(arg, '--max-per-category', i);
      i = nextIndex;
      const num = Number(value);
      if (!value || !Number.isInteger(num) || num < 1) {
        return { ok: false, error: `Invalid --max-per-category value: ${String(value ?? '')} (expected an integer >= 1)` };
      }
      maxPerCategory = num;
    } else if (arg.startsWith('-')) {
      return { ok: false, error: `Unknown check option: ${arg}` };
    } else if (!url) {
      url = arg;
    } else {
      return { ok: false, error: `Unexpected argument: ${arg}` };
    }
  }

  if (!url) {
    return { ok: false, error: 'Missing target URL. Usage: layout-scan check <url>' };
  }

  if (updateBaseline && !baselinePath) {
    return { ok: false, error: '--update-baseline requires --baseline <file>.' };
  }

  const viewports: ViewportSpec[] = [];
  if (customViewports.length > 0) {
    if (mobile) viewports.push(MOBILE_VIEWPORT);
    if (desktop) viewports.push(DESKTOP_VIEWPORT);
    for (const spec of customViewports) {
      if (!viewports.some((v) => v.width === spec.width && v.height === spec.height)) {
        viewports.push(spec);
      }
    }
  } else if (mobile && !desktop) {
    viewports.push(MOBILE_VIEWPORT);
  } else if (desktop && !mobile) {
    viewports.push(DESKTOP_VIEWPORT);
  } else {
    viewports.push(MOBILE_VIEWPORT, DESKTOP_VIEWPORT);
  }

  return {
    ok: true,
    url,
    viewports,
    maxCls,
    waitForClsMs,
    checkA11y,
    format: format ?? 'agent',
    json,
    prComment,
    screenshotPath,
    screenshotUrl,
    outputPath,
    ignoreSelectors,
    baselinePath,
    updateBaseline,
    ...(maxPerCategory !== undefined ? { maxPerCategory } : {}),
  };
}

/**
 * Resolves synchronous CLI flags (`--version`, `--snippet`, `--ci`, `--agent-prompt`, `--bookmarklet`, `--help`).
 */
export function runCli(argv: string[]): CliResult {
  const args = new Set(argv);

  if (args.has('--version') || args.has('-v')) {
    return { exitCode: 0, output: `layout-scan v${LAYOUT_SCAN_VERSION}\n` };
  }
  if (args.has('--snippet')) {
    return { exitCode: 0, output: SNIPPET_TEXT };
  }
  if (args.has('--ci')) {
    return { exitCode: 0, output: buildCiSnippet() };
  }
  if (args.has('--agent-prompt')) {
    return { exitCode: 0, output: AGENT_PROMPT_TEXT };
  }
  if (args.has('--bookmarklet')) {
    return { exitCode: 0, output: `${buildBookmarklet()}\n` };
  }
  if (args.has('--help') || args.has('-h') || argv.length === 0) {
    return { exitCode: 0, output: HELP_TEXT };
  }

  const unknown = argv.find((a) => a.startsWith('-')) ?? argv[0];
  return {
    exitCode: 1,
    output: `Unknown option: ${unknown}\n\n${HELP_TEXT}`,
    stream: 'stderr',
  };
}

/**
 * Executes full CLI commands including `check <url>` (async browser audit) and synchronous flags.
 */
export async function runCliAsync(
  argv: string[],
  deps: CliRuntimeDeps = {},
): Promise<CliResult> {
  if (argv[0] === 'check') {
    const parsed = parseCheckArgs(argv.slice(1));
    if (!parsed.ok) {
      return { exitCode: 1, output: `${parsed.error}\n\n${HELP_TEXT}`, stream: 'stderr' };
    }

    let result: AuditUrlResult;
    try {
      const auditor = deps.auditUrl ?? auditUrlWithBrowser;
      result = await auditor({
        url: parsed.url,
        viewports: parsed.viewports,
        maxCls: parsed.maxCls,
        waitForClsMs: parsed.waitForClsMs,
        screenshotPath: parsed.screenshotPath,
        ...(parsed.checkA11y ? { checkA11y: true } : {}),
        ...(parsed.ignoreSelectors.length > 0 ? { ignoreSelectors: parsed.ignoreSelectors } : {}),
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return { exitCode: 1, output: `[layout-scan] Error: ${msg}\n`, stream: 'stderr' };
    }

    const failOn = parsed.checkA11y ? { touchTargets: true, contrast: true } : {};
    let passed = result.passed;
    let baselineSection = '';
    let baselineDiagnostics = '';
    let comparison: ReturnType<typeof compareWithBaseline> | undefined;

    if (parsed.baselinePath) {
      const baselineFile = path.resolve(parsed.baselinePath);
      if (parsed.updateBaseline) {
        try {
          fs.mkdirSync(path.dirname(baselineFile), { recursive: true });
          fs.writeFileSync(baselineFile, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          return {
            exitCode: 1,
            output: `[layout-scan] Error: failed to write --baseline file: ${msg}\n`,
            stream: 'stderr',
          };
        }
        passed = true;
        baselineDiagnostics = `[layout-scan] Baseline updated: ${parsed.baselinePath} (${result.reports.length} viewport report(s)).\n`;
      } else {
        let baselineReports: LayoutReport[];
        try {
          baselineReports = parseBaselineReports(
            JSON.parse(fs.readFileSync(baselineFile, 'utf8')) as unknown,
          );
        } catch (error) {
          const code = (error as { code?: unknown } | null)?.code;
          const msg =
            code === 'ENOENT'
              ? `baseline file not found: ${parsed.baselinePath}. Create it first with --baseline ${parsed.baselinePath} --update-baseline.`
              : `failed to read --baseline file: ${error instanceof Error ? error.message : String(error)}`;
          return { exitCode: 1, output: `[layout-scan] Error: ${msg}\n`, stream: 'stderr' };
        }
        comparison = compareWithBaseline(baselineReports, result.reports, {
          maxCls: result.maxCls,
          failOn,
        });
        passed = comparison.passed;
        const parts = comparison.setDiff.diffs.map((d) => formatDiffForAgent(d.diff));
        for (const report of comparison.setDiff.unmatchedCurrent) {
          parts.push(
            `[layout-scan diff] ${report.viewport.width}x${report.viewport.height} has no baseline counterpart; all of its findings count.`,
          );
        }
        baselineSection = `\n## BASELINE (${parsed.baselinePath})\n${parts.join('\n\n')}\n`;
        baselineDiagnostics = `[layout-scan] Baseline ${comparison.passed ? 'PASS' : 'FAIL'}: ${comparison.newBlockingIssues} new blocking finding(s) vs ${parsed.baselinePath}.\n`;
      }
    }

    const baselineJson = comparison
      ? {
          file: parsed.baselinePath,
          passed: comparison.passed,
          newBlockingIssues: comparison.newBlockingIssues,
          perViewport: comparison.perViewport,
        }
      : undefined;
    const output =
      parsed.format === 'github'
        ? `${formatGitHubAnnotations(result.reports, {
            maxCls: result.maxCls,
            failOn,
            srcRoot: process.cwd(),
            ...(comparison ? { baseline: comparison.setDiff } : {}),
          })}\n`
        : parsed.format === 'sarif'
        ? `${JSON.stringify(
            formatSarif(result.reports, {
              srcRoot: process.cwd(),
              ...(comparison ? { baseline: comparison.setDiff } : {}),
            }),
            null,
            2,
          )}\n`
        : parsed.format === 'pr-comment' || parsed.prComment
          ? `${formatGitHubPrComment(result.reports, {
              url: result.url || parsed.url,
              maxCls: result.maxCls,
              ...(parsed.checkA11y ? { failOn: { touchTargets: true, contrast: true } } : {}),
              ...(comparison ? { baseline: comparison } : {}),
              ...(parsed.maxPerCategory !== undefined ? { maxPerCategory: parsed.maxPerCategory } : {}),
              screenshotUrl: parsed.screenshotUrl,
              screenshotArtifactName:
                !parsed.screenshotUrl && parsed.screenshotPath
                  ? path.basename(parsed.screenshotPath)
                  : undefined,
            })}\n`
          : parsed.format === 'json' || parsed.json
            ? `${JSON.stringify(
                baselineJson
                  ? { ...result, passed, baseline: baselineJson }
                  : result.reports.length === 1
                    ? result.reports[0]
                    : result,
                null,
                2,
              )}\n`
            : `${result.reports
                .map((r) => formatForAgent(r, { maxPerCategory: parsed.maxPerCategory }))
                .join('\n\n')}\n${baselineSection}`;

    const exitCode = passed ? 0 : 1;

    if (parsed.outputPath) {
      try {
        const resolved = path.resolve(parsed.outputPath);
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        fs.writeFileSync(resolved, output, 'utf8');
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return {
          exitCode: 1,
          output: `[layout-scan] Error: failed to write --output file: ${msg}\n`,
          stream: 'stderr',
        };
      }
      return {
        exitCode,
        output: '',
        stream: 'stdout',
        diagnostics: `${baselineDiagnostics}[layout-scan] ${passed ? 'PASS' : 'FAIL'} — report written to ${parsed.outputPath}\n`,
      };
    }

    return {
      exitCode,
      output,
      stream: 'stdout',
      ...(baselineDiagnostics ? { diagnostics: baselineDiagnostics } : {}),
    };
  }

  return runCli(argv);
}

const MCP_TOOLS = [
  {
    name: 'audit_url',
    title: 'Audit URL for CSS layout bugs',
    annotations: {
      title: 'Audit URL for CSS layout bugs',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Audits a web page URL for CSS layout bugs (trapped z-index stacking contexts, broken position: sticky, horizontal overflow, Core Web Vitals CLS, plus WCAG 2.2 touch-target sizes and color contrast) at mobile (375x812) and/or desktop (1280x800) viewports, returning exact root causes and minimal CSS fixes.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description:
            'HTTP or HTTPS URL to audit (e.g. http://localhost:3000). file:// URLs require the server to be started with --allow-file-urls.',
        },
        viewport: {
          type: 'string',
          default: 'both',
          pattern: '^(mobile|desktop|both|\\d{3,5}x\\d{3,5})$',
          description:
            'Viewport to audit: mobile (375x812), desktop (1280x800), both (default), or a custom WIDTHxHEIGHT such as 390x844.',
        },
        ignore: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 50,
          description:
            'CSS selectors to exclude from every detector (e.g. third-party chat widgets or ads), like the data-layout-scan-ignore attribute.',
        },
        maxCls: {
          type: 'number',
          default: 0.1,
          description: 'Maximum allowed CLS session-window score threshold.',
        },
        waitForClsMs: {
          type: 'number',
          default: 250,
          minimum: 0,
          maximum: 30000,
          description: 'Milliseconds to wait after load to collect async layout shifts (capped at 30000).',
        },
        checkA11y: {
          type: 'boolean',
          default: false,
          description:
            'Fail on WCAG 2.2 touch-target and color-contrast findings in addition to geometry/CLS checks.',
        },
        maxPerCategory: {
          type: 'number',
          default: 25,
          minimum: 1,
          description:
            'Maximum findings listed per category (counts and the PASS/FAIL verdict always use every finding). The text is also capped at 60000 characters.',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'get_layout_snapshot',
    title: 'Token-efficient layout snapshot',
    annotations: {
      title: 'Token-efficient layout snapshot',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Returns a token-efficient layout snapshot for a web page URL optimized for LLM context budgets (severity counts, top issues per category with selector, concise fix, and React file:line; omits raw bounding rects unless includeRects is true).',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description:
            'HTTP or HTTPS URL to inspect (e.g. http://localhost:3000). file:// URLs require the server to be started with --allow-file-urls.',
        },
        viewport: {
          type: 'string',
          default: 'both',
          pattern: '^(mobile|desktop|both|\\d{3,5}x\\d{3,5})$',
          description:
            'Viewport to audit: mobile (375x812), desktop (1280x800), both (default), or a custom WIDTHxHEIGHT such as 390x844.',
        },
        ignore: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 50,
          description:
            'CSS selectors to exclude from every detector (e.g. third-party chat widgets or ads), like the data-layout-scan-ignore attribute.',
        },
        maxCls: {
          type: 'number',
          default: 0.1,
          description: 'Maximum allowed CLS session-window score threshold.',
        },
        waitForClsMs: {
          type: 'number',
          default: 250,
          minimum: 0,
          maximum: 30000,
          description: 'Milliseconds to wait after load to collect async layout shifts (capped at 30000).',
        },
        maxPerCategory: {
          type: 'number',
          default: 5,
          description: 'Maximum number of top issues included per category.',
        },
        format: {
          type: 'string',
          enum: ['text', 'json'],
          default: 'text',
          description: 'Compact output format: text (default) or minified json.',
        },
        includeRects: {
          type: 'boolean',
          default: false,
          description: 'Include raw element bounding rect coordinates (defaults to false).',
        },
        checkA11y: {
          type: 'boolean',
          default: false,
          description:
            'Fail verdict on WCAG 2.2 touch-target and color-contrast findings (defaults to false).',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'get_ci_guard',
    title: 'Generate CI guard / setup snippet',
    annotations: {
      title: 'Generate CI guard / setup snippet',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Generates a ready-to-use Playwright layout regression test (`expectNoLayoutBugs`), React/browser dev HUD setup snippet, or AI agent CSS debugging prompt.',
    inputSchema: {
      type: 'object',
      properties: {
        targetUrl: {
          type: 'string',
          default: 'http://localhost:3000',
          description: 'Target URL to include in the generated Playwright guard.',
        },
        maxCls: {
          type: 'number',
          default: 0.1,
          description: 'Maximum CLS threshold for the Playwright assertion.',
        },
        mode: {
          type: 'string',
          enum: ['playwright', 'snippet', 'agent-prompt'],
          default: 'playwright',
          description: 'Integration template type to generate.',
        },
      },
    },
  },
];

function resolveMcpPolicy(deps: McpServerDeps): { allowFileUrls: boolean; allowedHosts: string[] } {
  const env = typeof process !== 'undefined' ? process.env : {};
  const envAllowFile = /^(1|true|yes)$/i.test(env.LAYOUT_SCAN_MCP_ALLOW_FILE_URLS ?? '');
  const envHosts = (env.LAYOUT_SCAN_MCP_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return {
    allowFileUrls: deps.allowFileUrls ?? envAllowFile,
    allowedHosts: (deps.allowedHosts ?? envHosts).map((h) => h.trim().toLowerCase()).filter(Boolean),
  };
}

/**
 * Returns an error string when `rawUrl` violates the MCP `audit_url` policy, else `null`.
 * Default: http/https only, any host. `file://` requires `allowFileUrls`.
 */
function checkMcpUrlPolicy(rawUrl: string, deps: McpServerDeps): string | null {
  let normalized: string;
  try {
    normalized = normalizeCheckUrl(rawUrl);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const parsed = new URL(normalized);
  const policy = resolveMcpPolicy(deps);
  if (parsed.protocol === 'file:') {
    return policy.allowFileUrls
      ? null
      : 'file:// URLs are disabled for the MCP server. Restart it with `layout-scan mcp --allow-file-urls` (or LAYOUT_SCAN_MCP_ALLOW_FILE_URLS=1) to allow local files.';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return `Unsupported URL protocol "${parsed.protocol}". Use http:// or https://.`;
  }
  if (policy.allowedHosts.length > 0) {
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const allowed = policy.allowedHosts.some((h) => h.replace(/^\[|\]$/g, '') === host);
    if (!allowed) {
      return `Host "${parsed.hostname}" is not in the MCP allowlist (${policy.allowedHosts.join(', ')}).`;
    }
  }
  return null;
}

/**
 * Re-checks the URL each report actually ended on (after HTTP / JS redirects) against the host
 * allowlist and `file://` policy, so `--allowed-hosts localhost` cannot be bypassed by a page
 * that redirects elsewhere. Returns an error string for the first violation, else `null`.
 */
function checkMcpFinalUrls(reports: LayoutReport[], deps: McpServerDeps): string | null {
  const policy = resolveMcpPolicy(deps);
  for (const report of reports) {
    const finalUrl = typeof report.url === 'string' ? report.url : '';
    if (!finalUrl || finalUrl === 'about:blank') continue;
    let parsed: URL;
    try {
      parsed = new URL(finalUrl);
    } catch {
      continue;
    }
    if (parsed.protocol === 'file:' && !policy.allowFileUrls) {
      return `the page navigated to a file:// URL (${finalUrl}), which the MCP policy forbids.`;
    }
    if (
      policy.allowedHosts.length > 0 &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:')
    ) {
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (!policy.allowedHosts.some((h) => h.replace(/^\[|\]$/g, '') === host)) {
        return `the page redirected to host "${parsed.hostname}", which is not in the MCP allowlist (${policy.allowedHosts.join(', ')}); the report was discarded.`;
      }
    }
  }
  return null;
}

/**
 * Handles a single JSON-RPC 2.0 MCP message (`initialize`, `tools/list`, `tools/call`, `ping`).
 * Returns `null` for notifications (requests without `id`).
 */
export async function handleMcpMessage(
  request: JsonRpcRequest,
  deps: McpServerDeps = {},
): Promise<JsonRpcResponse | null> {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }

  const hasId = request.id !== undefined && request.id !== null;
  if (!hasId) {
    return null;
  }

  const id = request.id ?? null;
  const method = request.method;
  if (typeof method !== 'string') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Invalid Request: method must be a string' },
    };
  }
  const params =
    request.params && typeof request.params === 'object' && !Array.isArray(request.params)
      ? request.params
      : {};

  if (method === 'initialize') {
    const requestedVersion =
      typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
    // Echo the client's version when we support it; otherwise offer our latest supported version
    // (the client may then disconnect if it cannot speak it), per the MCP lifecycle spec.
    const protocolVersion = SUPPORTED_MCP_VERSIONS.includes(requestedVersion)
      ? requestedVersion
      : (SUPPORTED_MCP_VERSIONS[0] as string);

    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: 'layout-scan',
          version: LAYOUT_SCAN_VERSION,
        },
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name : '';
    const args =
      params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    if (toolName === 'get_ci_guard') {
      const mode = typeof args.mode === 'string' ? args.mode : 'playwright';
      let targetUrl = 'http://localhost:3000';
      if (typeof args.targetUrl === 'string' && args.targetUrl.trim()) {
        try {
          targetUrl = normalizeCheckUrl(args.targetUrl);
        } catch (error) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `get_ci_guard rejected: ${error instanceof Error ? error.message : String(error)}`,
                },
              ],
            },
          };
        }
      }
      const maxCls =
        typeof args.maxCls === 'number' && Number.isFinite(args.maxCls) && args.maxCls >= 0
          ? args.maxCls
          : 0.1;

      const text =
        mode === 'snippet'
          ? SNIPPET_TEXT
          : mode === 'agent-prompt'
            ? AGENT_PROMPT_TEXT
            : buildCiSnippet(targetUrl, maxCls);

      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text }],
        },
      };
    }

    if (toolName === 'audit_url' || toolName === 'get_layout_snapshot') {
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      if (!url) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: 'Missing required argument: url' }],
          },
        };
      }

      const urlPolicyError = checkMcpUrlPolicy(url, deps);
      if (urlPolicyError) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `${toolName} rejected: ${urlPolicyError}` }],
          },
        };
      }

      const viewportPreset =
        typeof args.viewport === 'string' ? args.viewport.trim().toLowerCase() : 'both';
      let viewports: ViewportSpec[];
      if (viewportPreset === 'both' || viewportPreset === '') {
        viewports = [MOBILE_VIEWPORT, DESKTOP_VIEWPORT];
      } else {
        const spec = parseViewportSpec(viewportPreset);
        if (!spec) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `${toolName} rejected: invalid viewport "${String(args.viewport)}". Use mobile, desktop, both, or WIDTHxHEIGHT (100-10000px), e.g. 390x844.`,
                },
              ],
            },
          };
        }
        viewports = [spec];
      }

      const ignoreSelectors = Array.isArray(args.ignore)
        ? args.ignore
            .filter((sel): sel is string => typeof sel === 'string' && sel.trim().length > 0)
            .map((sel) => sel.trim())
            .slice(0, 50)
        : [];

      const maxCls =
        typeof args.maxCls === 'number' && Number.isFinite(args.maxCls) && args.maxCls >= 0
          ? args.maxCls
          : 0.1;
      const waitForClsMs =
        typeof args.waitForClsMs === 'number' &&
        Number.isFinite(args.waitForClsMs) &&
        args.waitForClsMs >= 0
          ? Math.min(args.waitForClsMs, MAX_MCP_WAIT_FOR_CLS_MS)
          : 250;
      const checkA11y = args.checkA11y === true;

      try {
        const auditor = deps.auditUrl ?? auditUrlWithBrowser;
        const result = await auditor({
          url,
          viewports,
          maxCls,
          waitForClsMs,
          ...(checkA11y ? { checkA11y: true } : {}),
          ...(ignoreSelectors.length > 0 ? { ignoreSelectors } : {}),
        });

        const finalUrlError = checkMcpFinalUrls(result.reports, deps);
        if (finalUrlError) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: `${toolName} rejected: ${finalUrlError}` }],
            },
          };
        }

        if (toolName === 'get_layout_snapshot') {
          const snapshotFormat = args.format === 'json' ? 'json' : 'text';
          const maxPerCategory =
            typeof args.maxPerCategory === 'number' &&
            Number.isFinite(args.maxPerCategory) &&
            args.maxPerCategory >= 1
              ? Math.floor(args.maxPerCategory)
              : 5;
          const includeRects = args.includeRects === true;
          const snapshots = result.reports.map((r) =>
            formatAgentSnapshot(r, {
              format: snapshotFormat,
              maxPerCategory,
              includeRects,
            }),
          );
          const text =
            snapshotFormat === 'json'
              ? snapshots.length === 1
                ? (snapshots[0] ?? '{}')
                : JSON.stringify({
                    url: result.url,
                    passed: result.passed,
                    maxCls: result.maxCls,
                    snapshots: snapshots.map((s) => JSON.parse(s) as unknown),
                  })
              : `${capText(snapshots.join('\n\n'), MCP_MAX_TEXT_CHARS)}\n\nstatus: ${result.passed ? 'PASS' : 'FAIL'} (maxCls=${result.maxCls})`;

          return {
            jsonrpc: '2.0',
            id,
            result: {
              isError: false,
              content: [{ type: 'text', text }],
            },
          };
        }

        const auditMaxPerCategory =
          typeof args.maxPerCategory === 'number' &&
          Number.isFinite(args.maxPerCategory) &&
          args.maxPerCategory >= 1
            ? Math.floor(args.maxPerCategory)
            : MCP_DEFAULT_MAX_PER_CATEGORY;
        const summary = capText(
          result.reports
            .map((r) => formatForAgent(r, { maxPerCategory: auditMaxPerCategory }))
            .join('\n\n'),
          MCP_MAX_TEXT_CHARS,
        );
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: false,
            content: [
              {
                type: 'text',
                text: `${summary}\n\nStatus: ${result.passed ? 'PASS' : 'FAIL'} (maxCls=${result.maxCls})`,
              },
            ],
          },
        };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `${toolName} failed: ${msg}` }],
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32602,
        message: `Unknown tool: ${toolName}`,
      },
    };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: -32601,
      message: `Method not found: ${method}`,
    },
  };
}

/**
 * Starts a newline-delimited JSON-RPC 2.0 MCP server on `inputStream` / `outputStream`.
 */
export function startMcpStdioServer(
  inputStream: NodeJS.ReadableStream = process.stdin,
  outputStream: NodeJS.WritableStream = process.stdout,
  deps: McpServerDeps = {},
): void {
  let buffer = '';
  let chain = Promise.resolve();

  const processLine = async (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;

    let msg: JsonRpcRequest;
    try {
      msg = JSON.parse(line) as JsonRpcRequest;
    } catch {
      const errRes: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      };
      outputStream.write(`${JSON.stringify(errRes)}\n`);
      return;
    }

    let response: JsonRpcResponse | null;
    try {
      response = await handleMcpMessage(msg, deps);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const rawId = (msg as { id?: unknown } | null)?.id;
      response = {
        jsonrpc: '2.0',
        id: typeof rawId === 'string' || typeof rawId === 'number' ? rawId : null,
        error: { code: -32603, message: `Internal error: ${message}` },
      };
    }
    if (response) {
      outputStream.write(`${JSON.stringify(response)}\n`);
    }
  };

  // Never let one failing line poison the sequential chain (which would silently drop all later requests).
  const enqueue = (line: string) => {
    chain = chain.then(() => processLine(line)).catch(() => undefined);
  };

  const MAX_LINE_BYTES = 10 * 1024 * 1024;
  inputStream.setEncoding?.('utf8');
  inputStream.on('data', (chunk: string | Buffer) => {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (buffer.length > MAX_LINE_BYTES && !buffer.includes('\n')) {
      buffer = '';
      const errRes: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Request exceeds maximum line size (10 MiB)' },
      };
      outputStream.write(`${JSON.stringify(errRes)}\n`);
      return;
    }
    let newlineIndex = buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      if (line.length > MAX_LINE_BYTES) {
        const errRes: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Request exceeds maximum line size (10 MiB)' },
        };
        outputStream.write(`${JSON.stringify(errRes)}\n`);
      } else {
        enqueue(line);
      }
      newlineIndex = buffer.indexOf('\n');
    }
  });

  inputStream.on('end', () => {
    if (buffer.trim()) {
      const remaining = buffer;
      buffer = '';
      enqueue(remaining);
    }
  });
}

/**
 * Writes a `CliResult` to the correct process streams: reports to stdout (even on failure),
 * errors and diagnostics to stderr, and sets `process.exitCode`.
 */
export function writeCliResult(
  result: CliResult,
  stdout: NodeJS.WritableStream = process.stdout,
  stderr: NodeJS.WritableStream = process.stderr,
): void {
  const stream = result.stream ?? (result.exitCode === 0 ? 'stdout' : 'stderr');
  if (result.output) {
    (stream === 'stdout' ? stdout : stderr).write(result.output);
  }
  if (result.diagnostics) {
    stderr.write(result.diagnostics);
  }
  if (result.exitCode !== 0) {
    process.exitCode = result.exitCode;
  }
}

/**
 * Detects direct CLI execution reliably even when invoked via symlinks (`.bin/layout-scan`).
 */
export function isDirectCliExecution(
  argv1: string | undefined = typeof process !== 'undefined' && Array.isArray(process.argv)
    ? process.argv[1]
    : undefined,
  isRequireMain = typeof require !== 'undefined' &&
    typeof module !== 'undefined' &&
    require.main === module,
): boolean {
  if (isRequireMain) return true;
  if (typeof argv1 !== 'string' || !argv1) return false;
  const isCliFile = (filePath: string): boolean => {
    const base = path.basename(filePath);
    return base === 'cli.cjs' || base === 'cli.js' || base === 'cli.ts';
  };
  try {
    const resolved = fs.realpathSync(argv1);
    return isCliFile(resolved);
  } catch {
    return isCliFile(argv1);
  }
}

if (isDirectCliExecution()) {
  const argv = process.argv.slice(2);
  if (argv[0] === 'mcp') {
    const mcpArgs = argv.slice(1);
    const hostsFlagIndex = mcpArgs.findIndex(
      (a) => a === '--allowed-hosts' || a.startsWith('--allowed-hosts='),
    );
    const hostsFlag = hostsFlagIndex === -1 ? undefined : mcpArgs[hostsFlagIndex];
    const hostsRaw = hostsFlag?.includes('=')
      ? hostsFlag.slice('--allowed-hosts='.length)
      : hostsFlagIndex === -1
        ? undefined
        : mcpArgs[hostsFlagIndex + 1];
    const parsedHosts = hostsRaw
      ? hostsRaw.split(',').map((h) => h.trim()).filter(Boolean)
      : [];
    if (
      hostsFlagIndex !== -1 &&
      (!hostsRaw || hostsRaw.startsWith('--') || parsedHosts.length === 0)
    ) {
      process.stderr.write(
        '[layout-scan] Error: --allowed-hosts requires a comma-separated list of hostnames.\n',
      );
      process.exitCode = 1;
    } else {
      startMcpStdioServer(process.stdin, process.stdout, {
        ...(mcpArgs.includes('--allow-file-urls') ? { allowFileUrls: true } : {}),
        ...(parsedHosts.length > 0 ? { allowedHosts: parsedHosts } : {}),
      });
    }
  } else {
    void runCliAsync(argv).then(
      (result) => {
        writeCliResult(result);
      },
      (error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error);
        process.stderr.write(`[layout-scan] Error: ${msg}\n`);
        process.exitCode = 1;
      },
    );
  }
}
