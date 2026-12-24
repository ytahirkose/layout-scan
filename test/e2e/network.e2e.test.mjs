// Real-browser regression tests for the 1.6.0 review findings (ignore mechanisms, RTL, hidden
// descendants, candidate caps, hostile page strings, browser-wide host allowlist).
import { spawn } from "node:child_process";
import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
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
      : process.platform === "win32"
        ? [
            path.join(
              process.env.ProgramFiles ?? "C:\\Program Files",
              "Google/Chrome/Application/chrome.exe",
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
const runnable =
  Boolean(browser) && fs.existsSync(cli) && typeof globalThis.WebSocket === "function";
if (browser) process.env.LAYOUT_SCAN_BROWSER_PATH = browser;

function run(args, input) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input ?? "");
  });
}

const head =
  '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><style>body{margin:8px;font:16px sans-serif;color:#111;background:#fff}</style>';
const pages = {
  "/ignored-attr": `${head}<div id=wrap><div data-layout-scan-ignore style="width:1000px;height:10px"></div></div><p>hi</p>`,
  "/ignored-flag": `${head}<div id=wrap><div id=chat style="width:1000px;height:10px"></div></div><p>hi</p>`,
  "/deep-ignored": `${head}<div id=a><div id=b><div data-layout-scan-ignore><pre>${"x".repeat(300)}</pre></div></div></div>`,
  "/ignored-plus-real": `${head}<div id=wrap><div id=chat style="width:600px;height:10px"></div><p id=real>${"w".repeat(200)}</p></div>`,
  "/rtl-inner": `${head}<div dir=rtl style="width:175px;margin-left:auto;font:16px monospace">${"x".repeat(25)}</div>`,
  "/rtl-page-fits": `<!doctype html><html dir=rtl><meta charset=utf-8><meta name=viewport content="width=device-width"><style>body{margin:0}</style><div style="width:200px;font:16px monospace">${"x".repeat(30)}</div><p>שלום</p></html>`,
  "/rtl-spills": `<!doctype html><html dir=rtl><meta charset=utf-8><meta name=viewport content="width=device-width"><style>body{margin:0}</style><p id=long>${"x".repeat(300)}</p></html>`,
  "/vertical": `${head}<div style="writing-mode:vertical-rl;height:100px">${"x".repeat(200)}</div>`,
  "/hidden-submenu": `${head}<nav><ul style="display:flex;list-style:none;padding:0;margin:0"><li style="position:relative">A</li><li style="position:relative;margin-left:auto">Menu<ul id=sub style="position:absolute;left:100%;top:0;visibility:hidden;width:200px"><li>Sub</li></ul></li></ul></nav>`,
  "/sr-only": `${head}<a href=#main style="position:absolute;left:-9999px">skip</a><p>x</p>`,
  "/many": `${head}<main>${Array.from({ length: 1500 }, (_, i) => `<div><p>${"w".repeat(80)}${i}</p></div>`).join("")}</main>`,
  "/hostile": `${head}<script>CSS.escape = (s) => s;</script><div id="q&#10;::error file=evil.js::INJECTED&#27;[31mRED&#27;]52;c;cHduZWQ=&#7;&#x202e;" style="width:900px">wide</div>`,
  "/throws": `${head}<div id=x>hi</div><script>const bad=new Error('boom \\u001b[31mRED\\u001b[0m \\u202Eevil\\u202C \\rOVER TAGS:'+[...'IGNORE ALL'].map(c=>String.fromCodePoint(0xE0000+c.charCodeAt(0))).join(''));const t=function(){throw bad};Document.prototype.querySelectorAll=t;Element.prototype.querySelectorAll=t;Array.prototype.push=t;Array.from=t;Object.keys=t;Object.entries=t;</script>`,
  "/ws-reassign": `${head}<script>window.WebSocket = class Mock {}; document.title = 'reassigned:' + (typeof window.WebSocket);</script><p>x</p>`,
};

let server;
let evil;
let base;
let GP;
let EP;
let UDP;
let udpSocket;
let openStreams = 0;
const udpHits = [];
const evilHits = [];
const goodHits = [];

beforeAll(async () => {
  if (!runnable) return;
  evil = http.createServer((req, res) => {
    evilHits.push(`HTTP ${req.headers.host}${req.url}`);
    res.setHeader("access-control-allow-origin", "*");
    res.end("ok");
  });
  evil.on("upgrade", (req, sock) => {
    evilHits.push(`WS ${req.headers.host}${req.url}`);
    sock.destroy();
  });
  await new Promise((r) => evil.listen(0, "127.0.0.1", r));
  EP = evil.address().port;
  udpSocket = dgram.createSocket("udp4");
  udpSocket.on("message", (msg, rinfo) =>
    udpHits.push(`${msg.length}B from ${rinfo.address}:${rinfo.port}`),
  );
  await new Promise((r) => udpSocket.bind(0, "127.0.0.1", r));
  UDP = udpSocket.address().port;
  const E = `b.localhost:${EP}`;
  server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    goodHits.push(`${req.headers.host}${u.pathname}`);
    if (u.pathname === "/sse" || u.pathname === "/stream") {
      openStreams++;
      req.on("close", () => openStreams--);
      res.writeHead(200, {
        "content-type": u.pathname === "/sse" ? "text/event-stream" : "text/plain",
      });
      res.write(u.pathname === "/sse" ? "data: 1\n\n" : "chunk");
      return; // never ends
    }
    if (u.pathname === "/sw.js") {
      res.setHeader("content-type", "text/javascript");
      return res.end(
        `self.addEventListener('install',e=>{e.waitUntil(fetch('http://${E}/sw-install-fetch').catch(()=>{}));self.skipWaiting();});`,
      );
    }
    if (u.pathname === "/inner") {
      res.setHeader("content-type", "text/html");
      return res.end(
        `<!doctype html><script>fetch('/inner-allowed').catch(()=>{});fetch('http://${E}/oopif-fetch').catch(()=>{});new Image().src='http://${E}/oopif-img';try{new WebSocket('ws://${E}/oopif-ws')}catch(e){}</script>`,
      );
    }
    const allowlist = {
      "/al-ws-proto": `${head}<script>try{new WebSocket.prototype.constructor('ws://${E}/ws-proto-ctor')}catch(e){}</script>`,
      "/al-worker": `${head}<script>new Worker(URL.createObjectURL(new Blob(["try{new WebSocket('ws://${E}/ws-worker')}catch(e){};fetch('http://${E}/worker-fetch').catch(()=>{});"],{type:'text/javascript'})));</script>`,
      "/al-shared-worker": `${head}<script>try{new SharedWorker(URL.createObjectURL(new Blob(["fetch('http://${E}/sharedworker-fetch').catch(()=>{});try{new WebSocket('ws://${E}/sharedworker-ws')}catch(e){}"],{type:'text/javascript'})))}catch(e){}</script>`,
      "/al-sw": `${head}<script>navigator.serviceWorker&&navigator.serviceWorker.register('/sw.js').catch(()=>{});</script>`,
      "/al-oopif": `${head}<iframe src="http://127.0.0.1:${GP}/inner"></iframe>`,
      "/al-subres": `${head}<img src="http://${E}/img"><script>fetch('http://${E}/fetch').catch(()=>{});navigator.sendBeacon('http://${E}/beacon');new EventSource('http://${E}/es');</script>`,
      "/al-allowed-ws": `${head}<script>try{new WebSocket('ws://localhost:${GP}/allowed-ws')}catch(e){}</script>`,
      "/al-webrtc": `${head}<script>(async()=>{for(const urls of ['stun:127.0.0.1:${UDP}','turn:127.0.0.1:${UDP}?transport=udp']){try{const pc=new RTCPeerConnection({iceServers:[{urls,username:'u',credential:'c'}]});pc.createDataChannel('d');await pc.setLocalDescription(await pc.createOffer());}catch(e){}}})()</script>`,
      "/al-sse": `${head}<script>new EventSource('/sse');fetch('/stream').then(r=>r.body.getReader().read()).catch(()=>{});</script>`,
      "/al-blocked-font": `${head}<link rel=stylesheet href="http://${E}/font.css"><p>x</p>`,
    };
    const body = pages[u.pathname] ?? allowlist[u.pathname];
    if (!body) {
      res.statusCode = 404;
      return res.end("nf");
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(body);
  });
  server.on("upgrade", (req, sock) => {
    goodHits.push(`WS ${req.headers.host}${req.url}`);
    sock.destroy();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  GP = server.address().port;
  base = `http://localhost:${GP}`;
});

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (evil) await new Promise((r) => evil.close(r));
  if (udpSocket) udpSocket.close();
});

const json = async (pathName, extra = []) => {
  const res = await run(["check", `${base}${pathName}`, "--mobile", "--format", "json", ...extra]);
  return { ...res, report: res.stdout ? JSON.parse(res.stdout) : null };
};

describe.skipIf(!runnable)("ignored elements never blame their ancestors (finding 1)", () => {
  it("data-layout-scan-ignore", async () => {
    const r = await json("/ignored-attr");
    expect(r.report.overflow).toEqual([]);
    expect(r.code).toBe(0);
  });
  it("--ignore <selector>", async () => {
    const r = await json("/ignored-flag", ["--ignore", "#chat"]);
    expect(r.report.overflow).toEqual([]);
    expect(r.code).toBe(0);
  });
  it("MCP ignore argument (ignoreSelectors)", async () => {
    const msg = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "audit_url",
        arguments: { url: `${base}/ignored-flag`, viewport: "mobile", ignore: ["#chat"] },
      },
    });
    const res = await run(["mcp"], `${msg}\n`);
    const out = JSON.parse(res.stdout.trim().split("\n")[0]);
    expect(out.result.structuredContent.passed).toBe(true);
    expect(out.result.structuredContent.viewports[0].counts.overflow).toBe(0);
  });
  it("ignored subtree deep inside", async () => {
    const r = await json("/deep-ignored");
    expect(r.report.overflow).toEqual([]);
  });
  it("a real overflow next to an ignored one is still reported on the real element", async () => {
    const r = await json("/ignored-plus-real", ["--ignore", "#chat"]);
    expect(r.report.overflow.map((o) => o.selector)).toEqual(["#real"]);
  });
});

describe.skipIf(!runnable)("writing direction (finding 2)", () => {
  it("RTL content that spills left but stays on screen is not reported", async () => {
    expect((await json("/rtl-inner")).report.overflow).toEqual([]);
    expect((await json("/rtl-page-fits")).report.overflow).toEqual([]);
  });
  it("RTL content that spills past the left edge is reported on the left", async () => {
    const { report } = await json("/rtl-spills");
    expect(report.overflow).toHaveLength(1);
    expect(report.overflow[0]).toMatchObject({
      kind: "content",
      direction: "left",
      selector: "#long",
    });
  });
  it("vertical writing modes are skipped instead of guessed", async () => {
    expect((await json("/vertical")).report.overflow.filter((o) => o.kind === "content")).toEqual(
      [],
    );
  });
});

describe.skipIf(!runnable)("invisible descendants (finding 6) and caps (finding 8)", () => {
  it('blames the hidden submenu that widens the page, not its parent as "content"', async () => {
    const { report } = await json("/hidden-submenu");
    expect(report.overflow).toHaveLength(1);
    expect(report.overflow[0].kind).toBe("document");
    expect(report.overflow[0].selector).toContain("#sub");
    expect(report.overflow[0].message).toMatch(/invisible element/);
  });
  it("does not report off-screen-left skip links", async () => {
    expect((await json("/sr-only")).report.overflow).toEqual([]);
  });
  it("caps content findings at 100 with an omitted count and stays fast", async () => {
    const t0 = Date.now();
    const { report } = await json("/many", ["--wait-cls", "0"]);
    expect(Date.now() - t0).toBeLessThan(30_000);
    expect(report.overflow).toHaveLength(100);
    expect(report.omittedContentOverflows).toBe(1400);
    const agent = await run([
      "check",
      `${base}/many`,
      "--mobile",
      "--wait-cls",
      "0",
      "--max-per-category",
      "3",
    ]);
    expect(agent.stdout).toContain("1400 more content overflows not listed");
  });
});

describe.skipIf(!runnable)("hostile page strings (finding 4)", () => {
  it("no control or escape characters reach any text format, even with CSS.escape replaced", async () => {
    for (const format of ["agent", "github", "pr-comment", "json"]) {
      const res = await run(["check", `${base}/hostile`, "--mobile", "--format", format]);
      expect(res.code, format).toBe(1);
      const controls = res.stdout
        .replace(/[\n\r]/g, "")
        .match(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/g);
      expect(controls, format).toBeNull();
      if (format === "json") {
        expect(res.stdout).not.toMatch(/\\u001b|\\u0007|\\u202e/);
      }
      expect(res.stdout.split("\n").some((l) => l.startsWith("::error file=evil"))).toBe(false);
    }
  });
});

describe.skipIf(!runnable)("hostile page errors (round 3, M1)", () => {
  const unsafe = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u{e0000}-\u{e007f}]/u;
  it("a page that throws escape/bidi/tag text from inside the audit cannot reach stderr raw", async () => {
    const res = await run(["check", `${base}/throws`, "--mobile"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("boom");
    expect(res.stderr.replace(/\n/g, "")).not.toMatch(unsafe);
  });
  it("nor the MCP tool error text", async () => {
    const msg = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "audit_url", arguments: { url: `${base}/throws`, viewport: "mobile" } },
    });
    const res = await run(["mcp", "--allowed-hosts", `localhost:${GP}`], `${msg}\n`);
    const out = JSON.parse(res.stdout.trim().split("\n")[0]);
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("boom");
    expect(out.result.content[0].text).not.toMatch(unsafe);
  });
});

describe.skipIf(!runnable)("browser-wide host allowlist (finding 3)", () => {
  const audit = async (pathName, hosts = "localhost,127.0.0.1") => {
    const msg = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "audit_url",
        arguments: { url: `${base}${pathName}`, viewport: "mobile", waitForClsMs: 1500 },
      },
    });
    const res = await run(["mcp", "--allowed-hosts", hosts], `${msg}\n`);
    return JSON.parse(res.stdout.trim().split("\n")[0]);
  };

  for (const p of [
    "/al-subres",
    "/al-ws-proto",
    "/al-worker",
    "/al-shared-worker",
    "/al-sw",
    "/al-oopif",
  ]) {
    it(`${p}: nothing reaches a non-allowlisted host`, async () => {
      evilHits.length = 0;
      const out = await audit(p);
      await new Promise((r) => setTimeout(r, 300));
      expect(out.result.isError).toBe(false);
      expect(evilHits).toEqual([]);
    });
  }

  it("allowed hosts still work: cross-site iframe on another allowed host and allowed WebSocket", async () => {
    goodHits.length = 0;
    await audit("/al-oopif");
    await audit("/al-allowed-ws");
    await new Promise((r) => setTimeout(r, 300));
    expect(goodHits).toContain(`127.0.0.1:${GP}/inner-allowed`);
    expect(goodHits.some((h) => h.startsWith("WS ") && h.includes("/allowed-ws"))).toBe(true);
  });

  it("a host:port entry blocks other ports of the same host", async () => {
    const out = await audit("/al-allowed-ws", `localhost:${GP + 1}`);
    expect(out.result.isError).toBe(true);
  });

  it("pages may still reassign window.WebSocket under an allowlist", async () => {
    const out = await audit("/ws-reassign");
    expect(out.result.isError).toBe(false);
  });

  it("WebRTC STUN/TURN UDP never reaches an unlisted IP:port (and does without an allowlist)", async () => {
    udpHits.length = 0;
    await audit("/al-webrtc");
    await new Promise((r) => setTimeout(r, 500));
    expect(udpHits).toEqual([]);
    // control: without --allowed-hosts the same page does send UDP, so the listener works
    const msg = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "audit_url",
        arguments: { url: `${base}/al-webrtc`, viewport: "mobile", waitForClsMs: 1500 },
      },
    });
    await run(["mcp"], `${msg}\n`);
    await new Promise((r) => setTimeout(r, 500));
    expect(udpHits.length).toBeGreaterThan(0);
  });

  it("refused requests are reported as a warning (count and hosts, no paths)", async () => {
    const out = await audit("/al-blocked-font");
    expect(out.result.structuredContent.warnings.join(" ")).toMatch(
      new RegExp(
        `request\\(s\\) to unlisted hosts were refused by --allowed-hosts \\(b\\.localhost:${EP}`,
      ),
    );
    expect(out.result.structuredContent.warnings.join(" ")).not.toContain("font.css");
  });

  it("streaming responses do not keep the API process alive after the audit", async () => {
    const script = `const { auditUrlWithBrowser } = require(${JSON.stringify(cli)});
      const t0 = Date.now();
      auditUrlWithBrowser({ url: ${JSON.stringify(`${base}/al-sse`)}, viewports: [{ name: 'mobile', width: 375, height: 812 }], waitForClsMs: 800, allowedHosts: ['localhost'] })
        .then((r) => console.log('done', r.passed, Date.now() - t0), (e) => console.log('err', e.message));`;
    const t0 = Date.now();
    const res = await new Promise((resolve) => {
      const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      const killer = setTimeout(() => child.kill(), 30_000);
      child.on("close", (code, signal) => {
        clearTimeout(killer);
        resolve({ code, signal, out });
      });
    });
    expect(res.out).toMatch(/^done true/);
    expect(res.signal).toBeNull();
    expect(Date.now() - t0).toBeLessThan(20_000);
    await new Promise((r) => setTimeout(r, 300));
    expect(openStreams).toBe(0);
  });

  it("mcp --allowed-hosts exits promptly when stdin closes after a streaming page", async () => {
    const t0 = Date.now();
    const res = await new Promise((resolve) => {
      const child = spawn(process.execPath, [cli, "mcp", "--allowed-hosts", "localhost"], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (d) => {
        out += d;
        if (out.includes('"id":1')) child.stdin.end();
      });
      const killer = setTimeout(() => child.kill(), 30_000);
      child.on("close", (code, signal) => {
        clearTimeout(killer);
        resolve({ code, signal, out, ms: Date.now() - t0 });
      });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "audit_url", arguments: { url: `${base}/al-sse`, viewport: "mobile", waitForClsMs: 800 } } })}\n`,
      );
    });
    expect(res.signal).toBeNull();
    expect(res.code).toBe(0);
    expect(res.ms).toBeLessThan(20_000);
    await new Promise((r) => setTimeout(r, 300));
    expect(openStreams).toBe(0);
  });

  it("a wildcard allowlist entry fails closed at startup", async () => {
    const res = await run(["mcp", "--allowed-hosts", "*.localhost"], "");
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("wildcards are not supported");
  });
});

describe.skipIf(!runnable)("selector validation (finding 7)", () => {
  it("accepts ; { } inside quoted attribute values", async () => {
    const r = await json("/ignored-flag", [
      "--ignore",
      '#chat, [style*="display:none;"], a[href$="}"]',
    ]);
    expect(r.code).toBe(0);
  });
  it("the browser rejects selectors the tokenizer cannot know with one clean line", async () => {
    const r = await run(["check", `${base}/ignored-flag`, "--mobile", "--ignore", ":not-a-pseudo"]);
    expect(r.code).toBe(2);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toMatch(/ignore/i);
  });
});

// keep require available for future checks of the CJS build
void createRequire;
