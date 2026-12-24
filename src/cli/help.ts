import { LAYOUT_SCAN_VERSION } from "../core/version";

export const HELP_TEXT: string = `layout-scan v${LAYOUT_SCAN_VERSION} — CSS Geometry X-Ray for Humans & AI Agents

Usage:
  npx layout-scan check <url> [--mobile] [--desktop] [--viewport 390x844] [--max-cls 0.1] [--check-a11y]
                       [--ignore <selector>] [--baseline <file> [--update-baseline]]
                       [--format agent|json|pr-comment|sarif|github] [--output <file>]
                       [--max-per-category <n>] [--allow-http-errors]
                       [--screenshot <path>] [--screenshot-url <url>]
  npx layout-scan mcp [--allow-file-urls] [--allowed-hosts <host|host:port,...>]
  npx layout-scan [options]

Commands:
  check <url>          Audit a live URL via Playwright or local Chrome/Edge CDP (exit 1 on layout bugs,
                       2 when the audit cannot run)
  mcp                  Start zero-dependency stdio JSON-RPC 2.0 MCP server (tools: audit_url, get_layout_snapshot, get_ci_guard)

Check Options:
  --mobile             Audit mobile viewport (375x812)
  --desktop            Audit desktop viewport (1280x800)
  --viewport <WxH>     Audit a custom viewport, e.g. 390x844 (repeatable or comma-separated;
                       also accepts mobile/desktop). Default: mobile + desktop
  --max-cls <n>        Maximum allowed CLS session score (default: 0.1)
  --wait-cls <ms>      Wait duration after load to observe CLS shifts (default: 250, max: 120000)
  --check-a11y         Fail on WCAG 2.2 touch-target (<24px/<44px) and color-contrast (<4.5:1/<3:1) findings
  --ignore <selector>  Skip elements matching a CSS selector (repeatable), e.g. --ignore "#chat-widget"
  --baseline <file>    Compare with a saved JSON report and fail only on NEW blocking findings
  --update-baseline    Write the current result to --baseline <file> and exit 0
  --format <fmt>       Output format: agent (default), json, pr-comment, sarif, or github
                       (GitHub Actions ::error/::warning annotations)
  --json               Emit machine-readable JSON output
  --pr-comment         Emit GitHub Pull Request Markdown summary comment
  -o, --output <file>  Write the report to <file> instead of stdout (exit code unchanged)
  --max-per-category <n>  List at most <n> findings per category in agent / pr-comment output
  --allow-http-errors  Audit the page even if it answers with HTTP >= 400 (default: exit 2)
  --screenshot <path>  Capture annotated PNG screenshot highlighting bugs to <path>
  --screenshot-url <u> Public image URL embedded in --pr-comment output (local paths are
                       mentioned as an artifact name instead of a broken image embed)

  The report is always written to stdout (or --output); errors go to stderr. Exit codes:
  0 = pass; 1 = layout bugs found (with --baseline: only NEW ones); 2 = the audit could not run
  (usage error, navigation failure, HTTP >= 400 page, unreadable baseline, I/O error).
  Use \`... > report.sarif || STATUS=$?\` under \`bash -e\`.

MCP Options:
  --allow-file-urls    Allow file:// URLs in audit_url (default: http/https only)
  --allowed-hosts <l>  Comma-separated allowlist (host or host:port; no wildcards) for audit_url /
                       get_layout_snapshot (default: any host). All browser traffic (frames,
                       workers, service workers, WebSockets, redirects) goes through a loopback
                       proxy that refuses other hosts

Snippet / Setup Options:
  --snippet            Print 1-line browser / React setup snippet
  --ci                 Print Playwright CI layout guard snippet (expectNoLayoutBugs)
  --agent-prompt       Print system prompt instructions for AI coding agents
  --bookmarklet        Print single-line browser bookmarklet URL
  -v, --version        Show version number
  -h, --help           Show this help message
`;

export const SNIPPET_TEXT = `// Add to your app entry (e.g. main.tsx / layout.tsx in development):
import { startLayoutScan } from 'layout-scan';

if (process.env.NODE_ENV === 'development') {
  startLayoutScan();
}
`;

export function buildCiSnippet(targetUrl = "http://localhost:3000", maxCls = 0.1): string {
  // Values are emitted as JSON literals (never spliced into quotes) so a crafted URL cannot
  // break out of the string and inject code into the generated test file.
  const urlLiteral = JSON.stringify(targetUrl);
  const clsLiteral = Number.isFinite(maxCls) && maxCls >= 0 ? String(maxCls) : "0.1";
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

export const AGENT_PROMPT_TEXT = `# layout-scan Agent Instructions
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
