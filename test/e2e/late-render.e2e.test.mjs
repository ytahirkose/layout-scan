// Apps that render after `load` must not be audited while they are still empty.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = path.join(root, "dist/cli.cjs");
const hasBrowser = [
  process.env.LAYOUT_SCAN_BROWSER_PATH,
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].some((file) => file && fs.existsSync(file));
const runnable = hasBrowser && fs.existsSync(cli) && typeof globalThis.WebSocket === "function";

const page = (script) =>
  `<!doctype html><meta name="viewport" content="width=device-width"><title>t</title><script>${script}</script>`;
const wide = `document.body.innerHTML='<div id=wide style="width:3000px;height:20px">wide</div>'`;
const PAGES = {
  // Like a dynamic import: nothing blocks `load`, the content comes with the last response.
  "/late": page(
    `onload=()=>setTimeout(async()=>{await fetch('/slow');await fetch('/slow');${wide}},50)`,
  ),
  "/polling": page(`onload=()=>{${wide};setInterval(()=>fetch('/slow?'+Math.random()),200)}`),
};

let server;
let base;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    const body = PAGES[req.url];
    if (body) res.setHeader("content-type", "text/html").end(body);
    else setTimeout(() => res.end("ok"), 600);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server?.closeAllConnections?.() ?? server?.close());

function check(url) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, "check", url, "--viewport", "1280x800", "--json"]);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => {
      stdout += c;
    });
    child.stderr.on("data", (c) => {
      stderr += c;
    });
    child.on("close", (code) => resolve({ code, stderr, report: JSON.parse(stdout) }));
  });
}

describe.skipIf(!runnable).concurrent("1.7.2: pages that render after load", () => {
  it("audits the rendered app, not the empty shell", async () => {
    const { code, report } = await check(`${base}/late`);
    expect(report.overflow.map((i) => i.selector)).toContain("#wide");
    expect(code).toBe(1);
  });

  it("audits a page that never stops requesting, and says so", async () => {
    const { report, stderr } = await check(`${base}/polling`);
    expect(report.overflow.map((i) => i.selector)).toContain("#wide");
    expect(stderr).toContain("still had network requests");
  });
});
