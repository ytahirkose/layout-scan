// 1.6.2 review: an interrupted CDP-fallback audit must not leave an orphaned headless Chrome (with
// its unauthenticated DevTools port) or its temporary profile behind.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = path.join(root, "dist/cli.cjs");

function findBrowser() {
  const fromEnv = process.env.LAYOUT_SCAN_BROWSER_PATH || process.env.CHROME_PATH;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : [
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
        ];
  return candidates.find((c) => fs.existsSync(c)) ?? null;
}

const browser = findBrowser();
const runnable =
  process.platform !== "win32" &&
  Boolean(browser) &&
  fs.existsSync(cli) &&
  typeof globalThis.WebSocket === "function";

let server;
let base = "";
let downloadRequests = 0;
const downloadName = `layout-scan-e2e-${process.pid}-${Date.now()}.txt`;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    // Never answers: the audit is still navigating when the signal arrives.
    if (req.url === "/never") return;
    if (req.url.startsWith("/file")) {
      downloadRequests++;
      res.setHeader("content-type", "application/octet-stream");
      res.setHeader("content-disposition", `attachment; filename=${downloadName}`);
      return res.end("layout-scan e2e download probe");
    }
    if (req.url === "/download") {
      res.setHeader("content-type", "text/html");
      return res.end(
        `<!doctype html><p>ok</p><a id=a href=/file download=${downloadName}>d</a><script>onload=()=>{a.click();window.open('/file?popup')}</script>`,
      );
    }
    res.end("<!doctype html><p>ok</p>");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => {
  server?.closeAllConnections?.();
  server?.close();
});

function chromePidsUsing(dir) {
  try {
    return execFileSync("pgrep", ["-f", `user-data-dir=${dir}`], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!runnable)("1.6.2: signals during a CDP-fallback audit (R4-B1)", () => {
  for (const signal of ["SIGTERM", "SIGINT"]) {
    it(`${signal} to the CLI stops Chrome and removes its profile`, async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ls-sig-"));
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ls-cwd-")); // no Playwright here
      const child = spawn(
        process.execPath,
        [cli, "check", `${base}/never`, "--viewport", "375x812"],
        {
          cwd,
          env: { ...process.env, TMPDIR: tmp, LAYOUT_SCAN_BROWSER_PATH: browser },
          stdio: "ignore",
        },
      );
      const exited = new Promise((r) => child.on("exit", (code, sig) => r({ code, sig })));
      let profiles = [];
      for (let i = 0; i < 100 && profiles.length === 0; i++) {
        await wait(100);
        profiles = fs.readdirSync(tmp).filter((f) => f.startsWith("layout-scan-cdp-"));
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
            process.kill(pid, "SIGKILL");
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

// The browser is started through a wrapper that points the fresh profile's download directory at a
// temporary folder first, so even a regression cannot write into the real ~/Downloads (on macOS
// Chrome ignores $HOME for it).
const PREFS_WRAPPER = `#!/bin/sh
for a in "$@"; do
  case "$a" in
    --user-data-dir=*) d="\${a#--user-data-dir=}"; mkdir -p "$d/Default"
      printf '{"download":{"default_directory":"%s","directory_upgrade":true,"prompt_for_download":false},"savefile":{"default_directory":"%s"}}' "$LS_DOWNLOAD_DIR" "$LS_DOWNLOAD_DIR" > "$d/Default/Preferences";;
  esac
done
exec "$LS_REAL_BROWSER" "$@"
`;

describe.skipIf(!runnable)("1.6.2: an audited page cannot download files (R4-M2)", () => {
  it("denies downloads from the page and its popups", async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "ls-dl-"));
    const downloads = path.join(work, "downloads");
    const cwd = path.join(work, "cwd");
    const wrapper = path.join(work, "browser.sh");
    fs.mkdirSync(downloads);
    fs.mkdirSync(cwd);
    fs.writeFileSync(wrapper, PREFS_WRAPPER, { mode: 0o755 });
    const realDownload = path.join(os.homedir(), "Downloads", downloadName);
    try {
      downloadRequests = 0;
      const res = await new Promise((resolve) => {
        const child = spawn(
          process.execPath,
          [cli, "check", `${base}/download`, "--viewport", "375x812", "--wait-cls", "2500"],
          {
            cwd,
            env: {
              ...process.env,
              LAYOUT_SCAN_BROWSER_PATH: wrapper,
              LS_REAL_BROWSER: browser,
              LS_DOWNLOAD_DIR: downloads,
            },
            stdio: "ignore",
          },
        );
        child.on("exit", (code) => resolve({ code }));
      });
      expect(res.code).toBe(0);
      expect(downloadRequests).toBeGreaterThan(0); // the page really tried
      await wait(500);
      expect(fs.readdirSync(downloads)).toEqual([]);
      expect(fs.readdirSync(cwd)).toEqual([]);
      expect(fs.existsSync(realDownload)).toBe(false);
    } finally {
      // only ever this test's own uniquely named probe file
      if (
        fs.existsSync(realDownload) &&
        fs.readFileSync(realDownload, "utf8") === "layout-scan e2e download probe"
      ) {
        fs.unlinkSync(realDownload);
      }
      fs.rmSync(work, { recursive: true, force: true });
    }
  });
});

// A fake `playwright` package resolved from the working directory: no real browser needed.
const FAKE_PLAYWRIGHT = `
const report = { url: 'http://fake.test/', timestamp: 1, viewport: { width: 375, height: 812 }, clsTotal: 0, cls: [], overflow: [], sticky: [], stacking: [], totalIssues: 0 };
const never = () => new Promise(() => {});
module.exports.chromium = {
  launch: async () => ({
    newPage: async () => {
      let target = '';
      let evaluations = 0;
      return {
        goto: async (url) => { target = url; if (url.includes('/never')) await never(); return { status: () => 200 }; },
        url: () => target,
        evaluate: async () => (evaluations++ === 0 || !target.includes('/shot-hang') ? report : never()),
        screenshot: async () => (target.includes('/shot-hang') ? never() : new Uint8Array([137, 80, 78, 71])),
        close: async () => {},
      };
    },
    close: async () => {},
  }),
};
`;

function fakePlaywrightDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ls-fakepw-"));
  const pkg = path.join(dir, "node_modules", "playwright");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(
    path.join(pkg, "package.json"),
    '{"name":"playwright","version":"0.0.0","main":"index.js"}',
  );
  fs.writeFileSync(path.join(pkg, "index.js"), FAKE_PLAYWRIGHT);
  fs.writeFileSync(path.join(dir, "package.json"), '{"name":"t","private":true}');
  return dir;
}

const rpc = (id, method, params) => `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
const auditCall = (id, url, extra = {}) =>
  rpc(id, "tools/call", { name: "audit_url", arguments: { url, viewport: "mobile", ...extra } });

describe.skipIf(!fs.existsSync(cli) || process.platform === "win32")(
  "1.6.2: MCP server robustness (R4-M1, R4-L1, R4-L3)",
  () => {
    it("a screenshot that never finishes fails after the deadline and the next call still answers", async () => {
      const dir = fakePlaywrightDir();
      try {
        const child = spawn(process.execPath, [cli, "mcp"], {
          cwd: dir,
          stdio: ["pipe", "pipe", "pipe"],
        });
        let out = "";
        child.stdout.on("data", (c) => (out += c));
        child.stdin.write(auditCall(1, "http://fake.test/shot-hang", { screenshot: true }));
        child.stdin.write(auditCall(2, "http://fake.test/ok"));
        const started = Date.now();
        while (Date.now() - started < 60_000 && out.split("\n").filter(Boolean).length < 2)
          await wait(200);
        child.stdin.end();
        const lines = out
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l));
        expect(lines).toHaveLength(2);
        expect(lines[0].id).toBe(1);
        expect(lines[0].result.isError).toBe(true);
        expect(lines[0].result.content[0].text).toMatch(
          /Timed out after 30000 ms capturing the annotated screenshot/,
        );
        expect(lines[1].id).toBe(2);
        expect(lines[1].result.isError).not.toBe(true);
        await new Promise((r) => child.on("exit", r));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) {
      it(`${signal} during a Playwright-path audit stops the MCP server`, async () => {
        const dir = fakePlaywrightDir();
        try {
          const child = spawn(process.execPath, [cli, "mcp"], {
            cwd: dir,
            stdio: ["pipe", "pipe", "pipe"],
          });
          const exited = new Promise((r) => child.on("exit", (code, sig) => r({ code, sig })));
          child.stdin.write(auditCall(1, "http://fake.test/never"));
          await wait(1_500);
          child.kill(signal);
          const res = await Promise.race([exited, wait(15_000).then(() => "still running")]);
          if (res === "still running") child.kill("SIGKILL");
          expect(res).toEqual({ code: null, sig: signal });
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });
    }

    it("a client that closes stdout does not crash the server with EPIPE", async () => {
      const child = spawn(process.execPath, [cli, "mcp"], { stdio: ["pipe", "pipe", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (c) => (stderr += c));
      child.stdout.destroy();
      const exited = new Promise((r) => child.on("exit", (code, sig) => r({ code, sig })));
      for (let i = 1; i <= 20; i++) child.stdin.write(rpc(i, "tools/list", {}));
      child.stdin.end();
      const res = await exited;
      expect(stderr).not.toMatch(/EPIPE|Error|at /);
      expect(res).toEqual({ code: 0, sig: null });
    });
  },
);

// Final pre-release review (L1/L2): fakes only, no real browser needed.
describe.skipIf(!fs.existsSync(cli) || process.platform === "win32")(
  "1.6.2: exit and shutdown edge cases (R4-final L1, L2)",
  () => {
    it("check exits even when a helper of the browser keeps the stderr pipe open", async () => {
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "ls-l1-"));
      const helperPidFile = path.join(work, "helper.pid");
      const fakeBrowser = path.join(work, "browser.sh");
      // The "browser" leaves a helper behind that inherits stderr (like crashpad) and then exits.
      fs.writeFileSync(
        fakeBrowser,
        `#!/bin/sh\nsleep 60 &\necho $! > "${helperPidFile}"\nexit 1\n`,
        { mode: 0o755 },
      );
      try {
        const started = Date.now();
        const res = await new Promise((resolve) => {
          const child = spawn(
            process.execPath,
            [cli, "check", "http://127.0.0.1:9/", "--viewport", "375x812"],
            {
              cwd: work,
              env: { ...process.env, LAYOUT_SCAN_BROWSER_PATH: fakeBrowser, TMPDIR: work },
              stdio: ["ignore", "ignore", "pipe"],
            },
          );
          let stderr = "";
          child.stderr.on("data", (c) => (stderr += c));
          child.on("exit", (code) => resolve({ code, stderr }));
        });
        expect(res.code).toBe(2);
        expect(res.stderr).toContain("exited early");
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(fs.readdirSync(work).filter((f) => f.startsWith("layout-scan-cdp-"))).toEqual([]);
      } finally {
        try {
          process.kill(Number(fs.readFileSync(helperPidFile, "utf8")), "SIGKILL");
        } catch {
          // already gone
        }
        fs.rmSync(work, { recursive: true, force: true });
      }
    });

    // Fake Playwright whose launch creates a "profile" directory, settles after LAUNCH_MS (or never)
    // and removes the directory on close(); every launch is logged.
    const SLOW_LAUNCH_PLAYWRIGHT = `
const fs = require('fs'); const path = require('path');
const dir = process.env.LS_FAKE_DIR; const ms = Number(process.env.LS_LAUNCH_MS);
module.exports.chromium = {
  launch: () => {
    fs.appendFileSync(path.join(dir, 'launches.log'), 'launch\\n');
    const profile = fs.mkdtempSync(path.join(dir, 'pw-profile-'));
    const browser = {
      newPage: async () => ({ goto: () => new Promise(() => {}), url: () => '', evaluate: async () => ({}), close: async () => {} }),
      close: async () => fs.rmSync(profile, { recursive: true, force: true }),
    };
    // a real hanging launch holds a child process; an interval stands in for it
    return ms < 0 ? new Promise(() => setInterval(() => {}, 1000)) : new Promise((r) => setTimeout(() => r(browser), ms));
  },
};
`;

    function slowPlaywrightDir() {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ls-l2-"));
      const pkg = path.join(dir, "node_modules", "playwright");
      fs.mkdirSync(pkg, { recursive: true });
      fs.writeFileSync(
        path.join(pkg, "package.json"),
        '{"name":"playwright","version":"0.0.0","main":"index.js"}',
      );
      fs.writeFileSync(path.join(pkg, "index.js"), SLOW_LAUNCH_PLAYWRIGHT);
      fs.writeFileSync(path.join(dir, "package.json"), '{"name":"t","private":true}');
      return dir;
    }

    for (const [label, launchMs, args, queued] of [
      ["check, signal during a slow launch", 1_500, ["check", "http://fake.test/"], 0],
      ["mcp with queued calls, signal during the first launch", 1_500, ["mcp"], 3],
      ["check, launch that never settles", -1, ["check", "http://fake.test/"], 0],
    ]) {
      it(`${label}: the signal ends the process, nothing is left behind (L2)`, async () => {
        const dir = slowPlaywrightDir();
        try {
          const child = spawn(process.execPath, [cli, ...args], {
            cwd: dir,
            env: { ...process.env, LS_FAKE_DIR: dir, LS_LAUNCH_MS: String(launchMs) },
            stdio: ["pipe", "ignore", "ignore"],
          });
          const exited = new Promise((r) => child.on("exit", (code, sig) => r({ code, sig })));
          for (let i = 1; i <= queued; i++)
            child.stdin.write(auditCall(i, `http://fake.test/${i}`));
          for (let i = 0; i < 50 && !fs.existsSync(path.join(dir, "launches.log")); i++)
            await wait(100);
          await wait(300);
          child.kill("SIGTERM");
          const res = await Promise.race([exited, wait(20_000).then(() => "still running")]);
          if (res === "still running") child.kill("SIGKILL");
          expect(res).toEqual({ code: null, sig: "SIGTERM" });
          await wait(300);
          expect(
            fs.readFileSync(path.join(dir, "launches.log"), "utf8").trim().split("\n"),
          ).toHaveLength(1);
          if (launchMs >= 0)
            expect(fs.readdirSync(dir).filter((f) => f.startsWith("pw-profile-"))).toEqual([]);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });
    }
  },
);
