import { describe, expect, it, vi } from "vitest";
import {
  type AuditUrlOptions,
  type AuditUrlResult,
  assertNavigationOk,
  checkSelectorSyntax,
  createRequestGuard,
  createRequestPausedHandler,
  handleMcpMessage,
  normalizeCheckUrl,
  normalizeHostList,
  runCliAsync,
} from "../cli";
import type { LayoutReport } from "../types";

function report(width = 375, overrides: Partial<LayoutReport> = {}): LayoutReport {
  return {
    url: "http://localhost:3000/",
    timestamp: 0,
    viewport: { width, height: 812 },
    clsTotal: 0,
    totalIssues: 0,
    overflow: [],
    sticky: [],
    stacking: [],
    cls: [],
    ...overrides,
  } as LayoutReport;
}

function stub(result: Partial<AuditUrlResult> = {}) {
  return vi.fn(
    async (opts: AuditUrlOptions): Promise<AuditUrlResult> => ({
      url: opts.url,
      passed: true,
      maxCls: 0.1,
      reports: [report()],
      ...result,
    }),
  );
}

describe("HTTP error pages are not audited as the app", () => {
  it("rejects >= 400 unless allowed and ignores missing statuses", () => {
    expect(() => assertNavigationOk("http://x/", 404)).toThrow(/HTTP 404.*--allow-http-errors/);
    expect(() => assertNavigationOk("http://x/", 500)).toThrow(/HTTP 500/);
    expect(() => assertNavigationOk("http://x/", 404, true)).not.toThrow();
    expect(() => assertNavigationOk("http://x/", 200)).not.toThrow();
    expect(() => assertNavigationOk("http://x/", 304)).not.toThrow();
    expect(() => assertNavigationOk("file:///x", undefined)).not.toThrow();
  });

  it("forwards --allow-http-errors / allowHttpErrors to the auditor", async () => {
    const auditUrl = stub();
    await runCliAsync(["check", "http://localhost:3000", "--allow-http-errors"], { auditUrl });
    expect(auditUrl.mock.calls[0]?.[0].allowHttpErrors).toBe(true);
    await runCliAsync(["check", "http://localhost:3000"], { auditUrl });
    expect(auditUrl.mock.calls[1]?.[0].allowHttpErrors).toBeUndefined();

    const auditor = stub();
    await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "audit_url",
          arguments: { url: "http://localhost:3000", allowHttpErrors: true },
        },
      },
      { auditUrl: auditor },
    );
    expect(auditor.mock.calls[0]?.[0].allowHttpErrors).toBe(true);
  });
});

describe("exit codes: 1 = findings, 2 = audit could not run", () => {
  it("uses 2 for navigation/runtime and usage errors, 1 for findings", async () => {
    const crashed = await runCliAsync(["check", "http://localhost:3000"], {
      auditUrl: async () => {
        throw new Error("Navigation to http://localhost:3000/ returned HTTP 404; refusing");
      },
    });
    expect(crashed.exitCode).toBe(2);
    expect((await runCliAsync(["check", "http://localhost:3000", "--bogus"])).exitCode).toBe(2);
    const failing = await runCliAsync(["check", "http://localhost:3000"], {
      auditUrl: stub({
        passed: false,
        reports: [
          report(375, {
            totalIssues: 1,
            overflow: [
              {
                type: "overflow",
                severity: "error",
                selector: "#wide",
                direction: "right",
                overflowAmount: 100,
                rect: { left: 0, top: 0, right: 475, bottom: 10, width: 475, height: 10 },
                cause: "wide",
                suggestion: "max-width: 100%",
              } as never,
            ],
          }),
        ],
      }),
    });
    expect(failing.exitCode).toBe(1);
  });
});

describe("CLI ergonomics", () => {
  it("check --help / -h prints help with exit 0 and documents -o", async () => {
    for (const flag of ["--help", "-h"]) {
      const res = await runCliAsync(["check", flag]);
      expect(res.exitCode).toBe(0);
      expect(res.output).toContain("-o, --output <file>");
      expect(res.output).toContain("--allow-http-errors");
    }
  });

  it("does not guess a scheme for bare names (file names must not become DNS lookups)", () => {
    expect(normalizeCheckUrl("localhost:5173")).toBe("http://localhost:5173/");
    expect(normalizeCheckUrl("127.0.0.1:8080/a")).toBe("http://127.0.0.1:8080/a");
    expect(normalizeCheckUrl("localhost:3000?tab=1")).toBe("http://localhost:3000/?tab=1");
    expect(normalizeCheckUrl("localhost:3000#a")).toBe("http://localhost:3000/#a");
    for (const value of ["example.com:8080", "my-host:3000/a"]) {
      expect(() => normalizeCheckUrl(value)).toThrow(`or http://${value} for a local dev server`);
    }
    expect(() => normalizeCheckUrl("index.html")).toThrow(
      /Invalid URL "index.html".*file:\/\/\/absolute\/path\/index.html/,
    );
    expect(() => normalizeCheckUrl("example.com/pricing")).toThrow(
      /Invalid URL "example.com\/pricing".*Did you mean https:\/\/example.com\/pricing/,
    );
    expect(() => normalizeCheckUrl("192.168.1.5:3000")).toThrow(/Invalid URL/);
    expect(() => normalizeCheckUrl("not a host")).toThrow(/needs a full URL/);
    expect(() => normalizeCheckUrl("javascript:alert(1)")).toThrow();
  });

  it("caps --wait-cls so the evaluate timeout stays bounded", async () => {
    const res = await runCliAsync(["check", "http://localhost:3000", "--wait-cls", "999999"]);
    expect(res.exitCode).toBe(2);
    expect(res.output).toContain("0..120000");
  });

  it("rejects malformed ignore selectors before a browser starts", async () => {
    const auditUrl = stub();
    const res = await runCliAsync(["check", "http://localhost:3000", "--ignore", "a)"], {
      auditUrl,
    });
    expect(res.exitCode).toBe(2);
    expect(res.output).toContain("Invalid --ignore selector");
    expect(auditUrl).not.toHaveBeenCalled();

    const mcp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "audit_url", arguments: { url: "http://localhost:3000", ignore: ["[x"] } },
      },
      { auditUrl },
    );
    expect((mcp?.result as { isError: boolean }).isError).toBe(true);
    expect(auditUrl).not.toHaveBeenCalled();

    expect(checkSelectorSyntax("#chat-widget, .ads > iframe")).toBeNull();
    expect(checkSelectorSyntax('a[href="x)"]')).toBeNull();
    expect(checkSelectorSyntax(":is(.a, .b)")).toBeNull();
    expect(checkSelectorSyntax("div {")).not.toBeNull();
    expect(checkSelectorSyntax("a >")).not.toBeNull();
    expect(checkSelectorSyntax('"open')).not.toBeNull();
  });

  it("MCP errors carry only the first line of a browser exception", async () => {
    const res = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "audit_url", arguments: { url: "http://localhost:3000" } },
      },
      {
        auditUrl: async () => {
          throw new Error(
            "SyntaxError: bad\n    at eval (<anonymous>:1:1)\n    at secret/path.js:9",
          );
        },
      },
    );
    const text = (res?.result as { content: Array<{ text: string }> }).content[0]?.text ?? "";
    expect(text).toBe("audit_url failed: SyntaxError: bad");
  });

  it("prints viewport-meta warnings in agent output", async () => {
    const warning = "375x812: the page laid out at 980px instead of 375px";
    const res = await runCliAsync(["check", "http://localhost:3000", "--mobile"], {
      auditUrl: stub({ warnings: [warning], reports: [report(980)] }),
    });
    expect(res.output).toContain("## WARNINGS");
    expect(res.output).toContain(warning);
  });
});

describe("MCP 2025-11-25 + structured output", () => {
  it("negotiates 2025-11-25 and declares outputSchema", async () => {
    const init = await handleMcpMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25" },
    });
    expect((init?.result as { protocolVersion: string }).protocolVersion).toBe("2025-11-25");
    const older = await handleMcpMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: { protocolVersion: "2025-06-18" },
    });
    expect((older?.result as { protocolVersion: string }).protocolVersion).toBe("2025-06-18");

    const list = await handleMcpMessage({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    const tools = (list?.result as { tools: Array<{ name: string; outputSchema?: unknown }> })
      .tools;
    expect(tools.find((t) => t.name === "audit_url")?.outputSchema).toBeTruthy();
    expect(tools.find((t) => t.name === "get_layout_snapshot")?.outputSchema).toBeTruthy();
  });

  it("returns structuredContent alongside the text for both tools", async () => {
    for (const name of ["audit_url", "get_layout_snapshot"]) {
      const res = await handleMcpMessage(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: { url: "http://localhost:3000", viewport: "mobile" } },
        },
        { auditUrl: stub({ warnings: ["w1"] }) },
      );
      const result = res?.result as {
        content: Array<{ type: string; text?: string }>;
        structuredContent: {
          passed: boolean;
          viewports: Array<{ viewport: string; blockingIssues: number; counts: { total: number } }>;
          warnings: string[];
        };
      };
      expect(result.content[0]?.type).toBe("text");
      expect(result.content[0]?.text).toContain("w1");
      expect(result.structuredContent.passed).toBe(true);
      expect(result.structuredContent.viewports[0]).toMatchObject({
        viewport: "375x812",
        blockingIssues: 0,
        counts: { total: 0 },
      });
      expect(result.structuredContent.warnings).toEqual(["w1"]);
    }
  });
});

describe("opt-in MCP screenshot with hard caps", () => {
  const call = (args: Record<string, unknown>, result: Partial<AuditUrlResult>) => {
    const auditor = stub(result);
    return handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "audit_url", arguments: { url: "http://localhost:3000", ...args } },
      },
      { auditUrl: auditor },
    ).then((res) => ({ res, auditor }));
  };

  it("is off by default", async () => {
    const { res, auditor } = await call({}, {});
    expect(auditor.mock.calls[0]?.[0].captureScreenshot).toBeUndefined();
    const content = (res?.result as { content: unknown[] }).content;
    expect(content).toHaveLength(1);
  });

  it("returns an image block when requested and within the caps", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const { res, auditor } = await call(
      { screenshot: true, viewport: "mobile" },
      { screenshot: png },
    );
    expect(auditor.mock.calls[0]?.[0].captureScreenshot).toBe(true);
    const content = (res?.result as { content: Array<Record<string, unknown>> }).content;
    expect(content[1]).toEqual({
      type: "image",
      mimeType: "image/png",
      data: Buffer.from(png).toString("base64"),
    });
  });

  it("refuses oversized viewports and oversized PNGs", async () => {
    const big = await call(
      { screenshot: true, viewport: "2560x1600" },
      { screenshot: new Uint8Array(4) },
    );
    const bigContent = (big.res?.result as { content: Array<Record<string, unknown>> }).content;
    expect(bigContent[1]?.type).toBe("text");
    expect(String(bigContent[1]?.text)).toContain("screenshot omitted");

    const heavy = await call({ screenshot: true }, { screenshot: new Uint8Array(1_500_001) });
    const heavyContent = (heavy.res?.result as { content: Array<Record<string, unknown>> }).content;
    expect(heavyContent[1]?.type).toBe("text");
    expect(String(heavyContent[1]?.text)).toContain("1500001 bytes");
  });
});

describe("network allowlist", () => {
  it("allows only listed hosts; userinfo, IDN and numeric forms cannot spoof", () => {
    const guard = createRequestGuard(["localhost", "bücher.example"]);
    expect(guard("http://localhost:3000/a")).toBe(true);
    expect(guard("ws://localhost:3000/hmr")).toBe(true);
    expect(guard("https://xn--bcher-kva.example/")).toBe(true);
    expect(guard("https://bücher.example/")).toBe(true);
    expect(guard("http://localhost@evil.com/")).toBe(false);
    expect(guard("http://evil.com#@localhost")).toBe(false);
    expect(guard("http://localhost.evil.com/")).toBe(false);
    expect(guard("http://127.0.0.1/")).toBe(false);
    expect(guard("http://2130706433/")).toBe(false);
    expect(guard("wss://evil.com/")).toBe(false);
    expect(guard("ftp://localhost/")).toBe(false);
    expect(guard("javascript:alert(1)")).toBe(false);
    expect(guard("not a url")).toBe(false);
  });

  it("allows data:, blob: and about: but file: only when opted in", () => {
    const guard = createRequestGuard(["localhost"]);
    expect(guard("data:image/png;base64,AAAA")).toBe(true);
    expect(guard("blob:http://localhost:3000/123e4567")).toBe(true);
    expect(guard("about:blank")).toBe(true);
    expect(guard("file:///etc/passwd")).toBe(false);
    expect(createRequestGuard(["localhost"], true)("file:///tmp/x.html")).toBe(true);
  });

  it("normalizes allowlist entries (case, IDN, IPv6 brackets)", () => {
    expect(normalizeHostList([" LocalHost ", "BÜCHER.example", "[::1]", "", "localhost"])).toEqual([
      "localhost",
      "xn--bcher-kva.example",
      "::1",
    ]);
    expect(createRequestGuard(["[::1]"])("http://[::1]:8080/")).toBe(true);
  });

  it("answers every paused request exactly once, even when the guard throws", async () => {
    const send = vi.fn(async () => ({}));
    const blocked: string[] = [];
    const handler = createRequestPausedHandler(
      send,
      (url) => {
        if (url.includes("boom")) throw new Error("guard crashed");
        return url.startsWith("http://localhost");
      },
      (url) => blocked.push(url),
    );
    handler({ requestId: "a", request: { url: "http://localhost/ok" } });
    handler({ requestId: "b", request: { url: "http://evil.com/" } });
    handler({ requestId: "c", request: { url: "http://localhost/boom" } });
    handler({ requestId: "d", request: {} });
    handler({ request: { url: "http://localhost/" } }); // no requestId: nothing to answer
    expect(send.mock.calls).toEqual([
      ["Fetch.continueRequest", { requestId: "a" }],
      ["Fetch.failRequest", { requestId: "b", errorReason: "BlockedByClient" }],
      ["Fetch.failRequest", { requestId: "c", errorReason: "BlockedByClient" }],
      ["Fetch.failRequest", { requestId: "d", errorReason: "BlockedByClient" }],
    ]);
    expect(blocked).toEqual(["http://evil.com/", "http://localhost/boom", ""]);
  });

  it("still answers when the onBlocked callback or send throws", () => {
    const send = vi.fn(() => Promise.reject(new Error("target closed")));
    const handler = createRequestPausedHandler(
      send,
      () => false,
      () => {
        throw new Error("logger crashed");
      },
    );
    expect(() => handler({ requestId: "x", request: { url: "http://evil.com/" } })).not.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("supports host:port entries and rejects wildcards and URLs with a clear error", () => {
    const guard = createRequestGuard(["localhost:3000", "127.0.0.1"]);
    expect(guard("http://localhost:3000/")).toBe(true);
    expect(guard("ws://localhost:3000/hmr")).toBe(true);
    expect(guard("http://localhost:4000/")).toBe(false);
    expect(guard("http://localhost/")).toBe(false); // default port 80 != 3000
    expect(guard("http://127.0.0.1:9999/")).toBe(true);
    expect(createRequestGuard(["example.com:443"])("https://example.com/")).toBe(true);
    expect(createRequestGuard(["example.com:443"])("http://example.com/")).toBe(false);
    expect(normalizeHostList(["LOCALHOST:3000", "[::1]:8080", "::1"])).toEqual([
      "localhost:3000",
      "[::1]:8080",
      "::1",
    ]);
    expect(() => normalizeHostList(["*.example.com"])).toThrow(/wildcards are not supported/);
    expect(() => normalizeHostList(["http://localhost"])).toThrow(/not a URL/);
    expect(() => normalizeHostList(["localhost:99999"])).toThrow(/port/);
    expect(() => normalizeHostList(["user@localhost"])).toThrow(/Invalid --allowed-hosts entry/);
  });

  it("MCP rejects calls when the configured allowlist is malformed (fail closed)", async () => {
    const auditUrl = stub();
    const res = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "audit_url", arguments: { url: "http://localhost:3000" } },
      },
      { auditUrl, allowedHosts: ["*.localhost"] },
    );
    expect((res?.result as { isError: boolean }).isError).toBe(true);
    expect(JSON.stringify(res)).toContain("wildcards are not supported");
    expect(auditUrl).not.toHaveBeenCalled();
  });

  it("passes the MCP --allowed-hosts policy down to the browser auditor", async () => {
    const auditUrl = stub();
    await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_layout_snapshot", arguments: { url: "http://localhost:3000" } },
      },
      { auditUrl, allowedHosts: ["LOCALHOST"] },
    );
    expect(auditUrl.mock.calls[0]?.[0]).toMatchObject({
      allowedHosts: ["localhost"],
      allowFileUrls: false,
    });

    const rejected = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "audit_url", arguments: { url: "http://localhost@evil.com/" } },
      },
      { auditUrl, allowedHosts: ["localhost"] },
    );
    expect((rejected?.result as { isError: boolean }).isError).toBe(true);
    expect(auditUrl).toHaveBeenCalledTimes(1);
  });
});

describe("review fixes: control characters and selector tokenizer", () => {
  const ESC = "\u001b";
  const hostileSelector = `#q${ESC}[31mRED${ESC}]52;c;cHduZWQ=\u0007\u202e\t::error file=evil.js::X`;

  it("sanitizePageValue strips C0/C1/ESC/bidi controls from every string, keeps numbers", async () => {
    const { sanitizePageValue } = await import("../core/text-safety");
    const out = sanitizePageValue({
      a: hostileSelector,
      n: 3,
      list: [{ s: `x\u0085y\u009b` }],
      ["__proto__"]: { polluted: true },
    } as Record<string, unknown>);
    expect(JSON.stringify(out)).not.toMatch(/\\u001b|\\u0007|\\u0085|\\u009b|\u202e|\\t/);
    expect(out.n).toBe(3);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("formatters strip control characters even for reports that were not sanitized", async () => {
    const { formatForAgent, formatGitHubAnnotations, formatGitHubPrComment } = await import(
      "../index"
    );
    const r = report(375, {
      totalIssues: 1,
      overflow: [
        {
          type: "overflow",
          severity: "error",
          selector: hostileSelector,
          direction: "right",
          overflowPx: 10,
          viewportWidth: 375,
          rect: { left: 0, right: 385, width: 385 },
          message: hostileSelector,
          suggestedFix: hostileSelector,
        } as never,
      ],
    });
    for (const text of [formatForAgent(r), formatGitHubAnnotations(r), formatGitHubPrComment(r)]) {
      expect(text.replace(/[\r\n]/g, "")).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/);
      expect(text.split("\n").some((l) => l.startsWith("::error file=evil"))).toBe(false);
    }
  });

  it("accepts ; { } inside quoted attribute values and still rejects CSS rules", () => {
    expect(checkSelectorSyntax('[style*="display:none;"]')).toBeNull();
    expect(checkSelectorSyntax('a[href$="}"]')).toBeNull();
    expect(checkSelectorSyntax("a[title='{x}']")).toBeNull();
    expect(checkSelectorSyntax('a[href$="\\""]')).toBeNull();
    expect(checkSelectorSyntax("#chat { display: none }")).toMatch(/not a CSS rule/);
    expect(checkSelectorSyntax("a;b")).toMatch(/not a CSS rule/);
    expect(checkSelectorSyntax("a,,b")).toMatch(/empty selector/);
    expect(checkSelectorSyntax("a\\")).toMatch(/backslash/);
  });
});

describe("MCP oversized line framing and DevTools stderr tail", () => {
  it("discards bytes of an oversized MCP line until newline and parses the next request", async () => {
    const { PassThrough } = await import("node:stream");
    const { startMcpStdioServer } = await import("../cli/mcp/server");
    const input = new PassThrough();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk: Buffer) => {
      written += chunk.toString("utf8");
    });
    const done = startMcpStdioServer(input, output, { auditUrl: stub() });
    const big = "x".repeat(5 * 1024 * 1024);
    input.write(`${big}`);
    input.write(`${big}`);
    input.write(`${big}\n`);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 42, method: "ping" })}\n`);
    input.end();
    await done;
    const lines = written
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { id: number | null; error?: { code: number }; result?: object },
      );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ id: null, error: { code: -32600 } });
    expect(lines[1]).toMatchObject({ id: 42, result: {} });
  });

  it("drops the rest of an oversized line that arrives in pieces and answers the next request", async () => {
    const { PassThrough } = await import("node:stream");
    const { startMcpStdioServer } = await import("../cli/mcp/server");
    const input = new PassThrough();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk: Buffer) => {
      written += chunk.toString("utf8");
    });
    const done = startMcpStdioServer(input, output, { auditUrl: stub() });
    // The limit is passed before the newline comes: what follows still belongs to the same line.
    const big = "x".repeat(4 * 1024 * 1024);
    for (let i = 0; i < 4; i++) input.write(big);
    input.write("the end of it\n");
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" })}\n`);
    input.end();
    await done;
    const lines = written
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id: number | null; error?: { code: number } });
    expect(lines).toMatchObject([{ id: null, error: { code: -32600 } }, { id: 7 }]);
  });

  it("matches DevTools listening port even after more than 64 KiB of noisy stderr", async () => {
    const { EventEmitter } = await import("node:events");
    const { PassThrough } = await import("node:stream");
    const { waitForDevToolsPort } = await import("../cli/browser/launch");
    const child = new EventEmitter();
    const stderr = new PassThrough();
    const promise = waitForDevToolsPort(child as never, stderr, "chromium");
    stderr.write("noise ".repeat(14_000));
    stderr.write("\nDevTools listening on ws://127.0.0.1:49152/devtools/browser/abc\n");
    await expect(promise).resolves.toBe(49152);
  });
});

describe("MCP 2026-07-28 (no handshake)", () => {
  const PREFIX = "io.modelcontextprotocol/";
  const meta = (version: unknown = "2026-07-28") => ({
    _meta: {
      [`${PREFIX}protocolVersion`]: version,
      [`${PREFIX}clientCapabilities`]: {},
    },
  });
  const send = (method: string, params?: Record<string, unknown>) =>
    handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) },
      { auditUrl: stub() },
    );
  const serverInfo = { [`${PREFIX}serverInfo`]: { name: "layout-scan" } };

  it("answers server/discover, tools/list and tools/call without initialize", async () => {
    expect((await send("server/discover", meta()))?.result).toMatchObject({
      resultType: "complete",
      supportedVersions: ["2026-07-28"],
      capabilities: { tools: {} },
      ttlMs: expect.any(Number),
      cacheScope: "public",
      _meta: serverInfo,
    });
    const list = (await send("tools/list", meta()))?.result as { tools: unknown[] };
    expect(list).toMatchObject({ resultType: "complete", cacheScope: "public", _meta: serverInfo });
    expect(list.tools).toHaveLength(3);
    const call = await send("tools/call", {
      ...meta(),
      name: "audit_url",
      arguments: { url: "http://localhost:3000" },
    });
    expect(call?.result).toMatchObject({
      resultType: "complete",
      isError: false,
      structuredContent: { passed: true },
      _meta: serverInfo,
    });
  });

  it("rejects other versions, missing metadata and removed methods with the specified codes", async () => {
    expect((await send("tools/list", meta("1900-01-01")))?.error).toMatchObject({
      code: -32022,
      data: { supported: ["2026-07-28"], requested: "1900-01-01" },
    });
    expect((await send("server/discover"))?.error?.code).toBe(-32602);
    expect((await send("tools/list", meta(7)))?.error?.code).toBe(-32602);
    const noCapabilities = { _meta: { [`${PREFIX}protocolVersion`]: "2026-07-28" } };
    expect((await send("tools/list", noCapabilities))?.error?.code).toBe(-32602);
    expect((await send("ping", meta()))?.error?.code).toBe(-32601);
    expect((await send("tools/call", { ...meta(), name: "nope" }))?.error?.code).toBe(-32602);
  });

  it("keeps results of the handshake versions unchanged", async () => {
    const list = await send("tools/list", { _meta: { progressToken: 1 } });
    expect(Object.keys(list?.result as object)).toEqual(["tools"]);
    expect((await send("ping"))?.result).toEqual({});
  });
});

describe("MCP requests while an audit runs", () => {
  it("answers other requests at once and drops cancelled calls", async () => {
    const { PassThrough } = await import("node:stream");
    const { startMcpStdioServer } = await import("../cli/mcp/server");
    const input = new PassThrough();
    const output = new PassThrough();
    const ids: number[] = [];
    output.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").trim().split("\n")) {
        ids.push((JSON.parse(line) as { id: number }).id);
      }
    });
    const audited: string[] = [];
    let finishFirst = (): void => undefined;
    const firstMayFinish = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const answer = stub();
    const done = startMcpStdioServer(input, output, {
      auditUrl: async (options) => {
        audited.push(options.url);
        if (options.url.endsWith("/1")) await firstMayFinish;
        return answer(options);
      },
    });
    const write = (message: object): void => {
      input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    };
    const audit = (id: number): void =>
      write({
        id,
        method: "tools/call",
        params: { name: "audit_url", arguments: { url: `http://localhost/${id}` } },
      });
    const cancel = (requestId: number): void =>
      write({ method: "notifications/cancelled", params: { requestId } });

    audit(1);
    audit(2);
    audit(3);
    write({ id: 4, method: "tools/list" });
    await vi.waitFor(() => expect(ids).toEqual([4]));
    cancel(1);
    cancel(2);
    cancel(99);
    write({ id: 5, method: "ping" });
    await vi.waitFor(() => expect(ids).toEqual([4, 5]));
    finishFirst();
    input.end();
    await done;
    expect(ids).toEqual([4, 5, 3]);
    expect(audited).toEqual(["http://localhost/1", "http://localhost/3"]);
  });
});
