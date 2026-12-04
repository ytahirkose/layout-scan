const VERSION = '0.1.0';

const HELP_TEXT = `layout-scan v${VERSION} — CSS Geometry X-Ray for Humans & AI Agents

Usage:
  npx layout-scan [options]

Options:
  --snippet        Print 1-line browser / React setup snippet
  --ci             Print Playwright CI layout guard snippet (expectNoLayoutBugs)
  --agent-prompt   Print system prompt instructions for AI coding agents
  -v, --version    Show version number
  -h, --help       Show this help message
`;

const SNIPPET_TEXT = `// Add to your app entry (e.g. main.tsx / layout.tsx in development):
import { startLayoutScan } from 'layout-scan';

if (process.env.NODE_ENV === 'development') {
  startLayoutScan();
}
`;

const CI_TEXT = `// playwright.spec.ts — fail CI automatically on CSS layout bugs:
import { test } from '@playwright/test';
import { expectNoLayoutBugs } from 'layout-scan/playwright';

test('mobile & desktop pages have zero layout bugs', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('http://localhost:3000', { waitUntil: 'networkidle' });

  await expectNoLayoutBugs(page, {
    maxCls: 0.1,
    failOn: { overflow: true, sticky: true, stacking: true, cls: true },
  });
});
`;

const AGENT_PROMPT_TEXT = `# layout-scan Agent Instructions
When diagnosing z-index traps, broken position: sticky, horizontal overflow, or CLS:
1. NEVER guess fixes like adding \`z-[99999]\` or \`overflow-x: hidden\` on \`body\`.
2. Run \`expectNoLayoutBugs(page)\` from \`layout-scan/playwright\` or \`scanLayout()\` + \`formatForAgent(report)\` from \`layout-scan\`.
3. Read the exact root cause (e.g. ancestor \`transform\`/\`backdrop-filter\`/\`isolation\` creating a stacking context, ancestor \`overflow: hidden\` blocking \`sticky\`, or unclipped overflowing element) and apply the minimal root-cause CSS fix.
`;

/**
 * Resolves CLI stdout text for the given argv flags (exported for testing).
 */
export function runCli(argv: string[]): { exitCode: number; output: string } {
  const args = new Set(argv);

  if (args.has('--version') || args.has('-v')) {
    return { exitCode: 0, output: `layout-scan v${VERSION}\n` };
  }
  if (args.has('--snippet')) {
    return { exitCode: 0, output: SNIPPET_TEXT };
  }
  if (args.has('--ci')) {
    return { exitCode: 0, output: CI_TEXT };
  }
  if (args.has('--agent-prompt')) {
    return { exitCode: 0, output: AGENT_PROMPT_TEXT };
  }
  if (args.has('--help') || args.has('-h') || argv.length === 0) {
    return { exitCode: 0, output: HELP_TEXT };
  }

  const unknown = argv.find((a) => a.startsWith('-')) ?? argv[0];
  return {
    exitCode: 1,
    output: `Unknown option: ${unknown}\n\n${HELP_TEXT}`,
  };
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  (process.argv[1].endsWith('cli.cjs') ||
    process.argv[1].endsWith('cli.js') ||
    process.argv[1].endsWith('cli.ts'));

if (isDirectExecution) {
  const result = runCli(process.argv.slice(2));
  if (result.exitCode === 0) {
    process.stdout.write(result.output);
  } else {
    process.stderr.write(result.output);
    process.exitCode = result.exitCode;
  }
}
