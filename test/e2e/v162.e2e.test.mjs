// 1.6.2 review: an interrupted CDP-fallback audit must not leave an orphaned headless Chrome (with
// its unauthenticated DevTools port) or its temporary profile behind.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cli = path.join(root, 'dist/cli.cjs');

function findBrowser() {
  const fromEnv = process.env.LAYOUT_SCAN_BROWSER_PATH || process.env.CHROME_PATH;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const candidates =
    process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium']
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return candidates.find((c) => fs.existsSync(c)) ?? null;
}

const browser = findBrowser();
const runnable =
  process.platform !== 'win32' && Boolean(browser) && fs.existsSync(cli) && typeof globalThis.WebSocket === 'function';

let server;
let base = '';
beforeAll(async () => {
  server = http.createServer((req, res) => {
    // Never answers: the audit is still navigating when the signal arrives.
    if (req.url === '/never') return;
    res.end('<!doctype html><p>ok</p>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => {
  server?.closeAllConnections?.();
  server?.close();
});

function chromePidsUsing(dir) {
  try {
    return execFileSync('pgrep', ['-f', `user-data-dir=${dir}`], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!runnable)('1.6.2: signals during a CDP-fallback audit (R4-B1)', () => {
  for (const signal of ['SIGTERM', 'SIGINT']) {
    it(`${signal} to the CLI stops Chrome and removes its profile`, async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-sig-'));
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-cwd-')); // no Playwright here
      const child = spawn(process.execPath, [cli, 'check', `${base}/never`, '--viewport', '375x812'], {
        cwd,
        env: { ...process.env, TMPDIR: tmp, LAYOUT_SCAN_BROWSER_PATH: browser },
        stdio: 'ignore',
      });
      const exited = new Promise((r) => child.on('exit', (code, sig) => r({ code, sig })));
      let profiles = [];
      for (let i = 0; i < 100 && profiles.length === 0; i++) {
        await wait(100);
        profiles = fs.readdirSync(tmp).filter((f) => f.startsWith('layout-scan-cdp-'));
      }
      expect(profiles).toHaveLength(1);
      const profile = path.join(tmp, profiles[0]);
      for (let i = 0; i < 100 && chromePidsUsing(profile).length === 0; i++) await wait(100);
      expect(chromePidsUsing(profile).length).toBeGreaterThan(0);
      await wait(300); // also covers a signal while Chrome is still starting up

      try {
        child.kill(signal);
        const res = await exited;
        expect(res.sig).toBe(signal); // default signal behaviour kept after the cleanup
        await wait(500);
        expect(chromePidsUsing(profile)).toEqual([]);
        expect(fs.existsSync(profile)).toBe(false);
      } finally {
        // never leave a browser behind, even when the assertions fail
        for (const pid of chromePidsUsing(profile)) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // already gone
          }
        }
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
});
