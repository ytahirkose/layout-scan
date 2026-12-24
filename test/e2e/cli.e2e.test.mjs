import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = path.join(root, "dist/cli.cjs");
const fixtures = path.join(root, "test/fixtures");

function findBrowser() {
  const fromEnv = process.env.LAYOUT_SCAN_BROWSER_PATH || process.env.CHROME_PATH;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ]
      : process.platform === "win32"
        ? [
            path.join(
              process.env.ProgramFiles ?? "C:\\Program Files",
              "Google/Chrome/Application/chrome.exe",
            ),
            path.join(
              process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
              "Microsoft/Edge/Application/msedge.exe",
            ),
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
const required = process.env.LAYOUT_SCAN_E2E === "1";
const nativeWebSocket = typeof globalThis.WebSocket === "function";
const runnable = Boolean(browser) && fs.existsSync(cli) && nativeWebSocket;

if (required && !runnable) {
  throw new Error(
    `LAYOUT_SCAN_E2E=1 but the e2e suite cannot run (browser: ${browser ?? "none"}, built CLI: ${fs.existsSync(cli)}, WebSocket: ${nativeWebSocket}).`,
  );
}

function run(args, input) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], {
      env: { ...process.env, ...(browser ? { LAYOUT_SCAN_BROWSER_PATH: browser } : {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input ?? "");
  });
}

let server;
let base;
const requests = [];

beforeAll(async () => {
  if (!runnable) return;
  server = http.createServer((req, res) => {
    requests.push(`${req.headers.host}${req.url}`);
    const port = server.address().port;
    const name = path.basename(new URL(req.url, "http://x").pathname);
    if (name === "inject.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      res.end(
        "const d=document.createElement('div');d.id='injected';d.style.cssText='width:2000px;height:10px';document.body.appendChild(d);",
      );
      return;
    }
    if (name === "redirect-away") {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/clean.html` });
      res.end();
      return;
    }
    const file = path.join(fixtures, name);
    if (!name.endsWith(".html") || !fs.existsSync(file)) {
      res.writeHead(404, { "content-type": "text/html" });
      res.end(
        '<!doctype html><meta name="viewport" content="width=device-width"><h1>Not found</h1>',
      );
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      fs.readFileSync(file, "utf8").replaceAll("__OTHER_ORIGIN__", `http://127.0.0.1:${port}`),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://localhost:${server.address().port}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe.skipIf(!runnable)("layout-scan check (real browser)", () => {
  it("passes a clean page with exit 0", async () => {
    const res = await run(["check", `${base}/clean.html`, "--mobile"]);
    expect(res.stderr).toBe("");
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("No layout bugs detected");
  });

  it("fails a mobile overflow with exit 1 and names the element", async () => {
    const res = await run(["check", `${base}/overflow.html`, "--mobile"]);
    expect(res.code).toBe(1);
    expect(res.stdout).toContain("#wide-banner");
  });

  it("detects text content overflow (long unbreakable URL)", async () => {
    const res = await run(["check", `${base}/long-url.html`, "--mobile", "--format", "json"]);
    expect(res.code).toBe(1);
    const report = JSON.parse(res.stdout);
    expect(
      report.overflow.some((o) => o.kind === "content" && o.selector.includes("long-url")),
    ).toBe(true);
  });

  it("refuses HTTP 404 pages with exit 2 unless --allow-http-errors", async () => {
    const res = await run(["check", `${base}/missing.html`, "--mobile"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("HTTP 404");
    const allowed = await run(["check", `${base}/missing.html`, "--mobile", "--allow-http-errors"]);
    expect(allowed.code).toBe(0);
  });

  it("warns when a mobile page has no meta viewport", async () => {
    const res = await run(["check", `${base}/no-viewport.html`, "--mobile"]);
    expect(res.stdout).toContain("## WARNINGS");
    expect(res.stdout).toMatch(/laid out at 980px/);
  });

  it("uses the dark canvas for contrast on color-scheme: dark pages", async () => {
    const res = await run([
      "check",
      `${base}/dark.html`,
      "--mobile",
      "--check-a11y",
      "--format",
      "json",
    ]);
    const report = JSON.parse(res.stdout);
    expect(report.contrast ?? []).toEqual([]);
    expect(res.code).toBe(0);
  });
});

describe.skipIf(!runnable)("layout-scan mcp (real browser)", () => {
  const call = (id, name, args) =>
    JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

  it("blocks redirects and third-party requests outside --allowed-hosts", async () => {
    requests.length = 0;
    const input = [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }),
      call(1, "audit_url", { url: `${base}/redirect-away`, viewport: "mobile" }),
      call(2, "audit_url", { url: `${base}/third-party.html`, viewport: "mobile" }),
    ].join("\n");
    const res = await run(["mcp", "--allowed-hosts", "localhost"], `${input}\n`);
    const lines = res.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const byId = Object.fromEntries(lines.map((l) => [l.id, l]));
    expect(byId[0].result.protocolVersion).toBe("2025-11-25");
    expect(byId[1].result.isError).toBe(true);
    expect(byId[1].result.content[0].text).toMatch(/BLOCKED_BY_CLIENT/);
    expect(byId[2].result.isError).toBe(false);
    expect(byId[2].result.structuredContent.passed).toBe(true);
    expect(requests.some((r) => r.startsWith("127.0.0.1"))).toBe(false);
  });

  it("returns structuredContent and an opt-in screenshot", async () => {
    const input = call(1, "audit_url", {
      url: `${base}/overflow.html`,
      viewport: "mobile",
      screenshot: true,
    });
    const res = await run(["mcp"], `${input}\n`);
    const msg = JSON.parse(res.stdout.trim().split("\n")[0]);
    expect(msg.result.structuredContent.passed).toBe(false);
    expect(msg.result.structuredContent.viewports[0].counts.overflow).toBeGreaterThan(0);
    const image = msg.result.content.find((c) => c.type === "image");
    expect(image?.mimeType).toBe("image/png");
    expect(Buffer.from(image.data, "base64").subarray(1, 4).toString()).toBe("PNG");
  });
});
