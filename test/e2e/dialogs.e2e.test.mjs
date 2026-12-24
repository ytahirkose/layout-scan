// A JavaScript dialog blocks the page until somebody answers it. Nobody can in a headless browser,
// so the Chrome/Edge fallback has to dismiss it (Playwright does so by itself).
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = path.join(root, "dist/cli.cjs");
const browser = [
  process.env.LAYOUT_SCAN_BROWSER_PATH,
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
].find((c) => c && fs.existsSync(c));
const runnable = Boolean(browser) && fs.existsSync(cli) && typeof WebSocket === "function";

const page = (script) =>
  `<!doctype html><meta name=viewport content="width=device-width"><div id=wide style="width:9000px">wide</div>${script}`;

let work;
let server;
let port;

beforeAll(async () => {
  // A copy outside the repository: from here the CLI cannot find an installed Playwright.
  work = fs.mkdtempSync(path.join(os.tmpdir(), "ls-dialogs-"));
  fs.cpSync(path.join(root, "dist"), path.join(work, "dist"), { recursive: true });
  const pages = {
    "/none": () => page(""),
    "/alert": () => page("<script>alert('hi')</script>"),
    "/answers": () =>
      page(
        "<script>if (confirm('ok?') === false && prompt('name?') === null) document.body.insertAdjacentHTML('beforeend', '<div id=dismissed style=\"width:8000px\">x</div>')</script>",
      ),
    // Every 50 ms: also while the audit runs and while the screenshot is taken.
    "/repeated": () => page("<script>setInterval(() => alert('again'), 50)</script>"),
    "/iframe": () => page(`<iframe src="http://localhost:${port}/alert"></iframe>`),
  };
  server = http.createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(pages[req.url]?.() ?? "");
  });
  await new Promise((r) => server.listen(0, r));
  port = server.address().port;
});

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r()));
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

function check(pathname, ...args) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        path.join(work, "dist/cli.cjs"),
        "check",
        `http://127.0.0.1:${port}${pathname}`,
        "--viewport",
        "800x600",
        "--format",
        "json",
        ...args,
      ],
      { cwd: work, env: { ...process.env, LAYOUT_SCAN_BROWSER_PATH: browser } },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe.skipIf(!runnable)("dialogs on the Chrome/Edge fallback", () => {
  it.concurrent.each(["/none", "/alert", "/repeated", "/iframe"])("audits %s", async (pathname) => {
    const { code, stdout, stderr } = await check(pathname);
    expect(stderr).not.toContain("did not finish loading");
    expect(code).toBe(1);
    expect(stdout).toContain("#wide");
  });

  it.concurrent("answers confirm() and prompt() like Cancel", async () => {
    const { stdout } = await check("/answers");
    expect(stdout).toContain("#dismissed");
  });

  it.concurrent("takes a screenshot of a page that keeps opening dialogs", async () => {
    const file = path.join(work, "shot.png");
    const { code } = await check("/repeated", "--screenshot", file);
    expect(code).toBe(1);
    expect(fs.statSync(file).size).toBeGreaterThan(1000);
  });
});
