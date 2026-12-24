import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AuditUrlOptions,
  type AuditUrlResult,
  handleMcpMessage,
  runCliAsync,
  startMcpStdioServer,
  writeCliResult,
} from "../cli";
import { getBrowserAuditExpression, getBrowserPageEvaluator } from "../core/page-audit";
import { injectAnnotationOverlayInBrowser } from "../core/screenshot-overlay";
import { normalizeSourceArtifact } from "../core/source-artifact";
import {
  diffLayoutReports,
  diffLayoutReportsByViewport,
  findOverflowElements,
  findTrappedZIndexElements,
  formatDiffForAgent,
  formatGitHubPrComment,
  formatSarif,
  isLayoutReportFailing,
  scanLayout,
} from "../index";
import { expectNoLayoutBugs } from "../playwright";
import type { LayoutReport, PageLike, StackingIssue } from "../types";

function mockRect(
  el: Element,
  rect: { left?: number; top?: number; width: number; height: number },
): void {
  const left = rect.left ?? 0;
  const top = rect.top ?? 0;
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      x: left,
      y: top,
      left,
      top,
      right: left + rect.width,
      bottom: top + rect.height,
      width: rect.width,
      height: rect.height,
      toJSON: () => ({}),
    }),
  });
}

function emptyReport(overrides: Partial<LayoutReport> = {}): LayoutReport {
  return {
    url: "http://localhost:3000/",
    timestamp: 1,
    viewport: { width: 375, height: 812 },
    clsTotal: 0,
    cls: [],
    overflow: [],
    sticky: [],
    stacking: [],
    totalIssues: 0,
    ...overrides,
  };
}

const overflowIssue = (selector: string, reactFile?: string) => ({
  type: "overflow" as const,
  selector,
  overflowPx: 40,
  direction: "right" as const,
  rect: { left: 0, right: 415, width: 415 },
  viewportWidth: 375,
  ...(reactFile
    ? {
        reactSource: {
          componentName: "Hero",
          fileName: reactFile,
          lineNumber: 12,
          columnNumber: 3,
        },
      }
    : {}),
  message: `${selector} overflows`,
  suggestedFix: "max-width: 100%",
});

describe("audit bug fixes", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    Object.defineProperty(document.documentElement, "clientWidth", {
      configurable: true,
      value: 375,
    });
    Object.defineProperty(document.documentElement, "clientHeight", {
      configurable: true,
      value: 812,
    });
    Object.defineProperty(window, "scrollX", { configurable: true, value: 0 });
    Object.defineProperty(window, "pageXOffset", { configurable: true, value: 0 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("CLI output streams (#1)", () => {
    const failing = emptyReport({ overflow: [overflowIssue("#wide")], totalIssues: 1 });
    const auditUrl = async (opts: AuditUrlOptions): Promise<AuditUrlResult> => ({
      url: opts.url,
      passed: false,
      maxCls: 0.1,
      reports: [failing],
    });

    it("keeps failing SARIF / PR-comment reports on stdout with exit code 1", async () => {
      const sarif = await runCliAsync(["check", "http://localhost:3000", "--format", "sarif"], {
        auditUrl,
      });
      expect(sarif.exitCode).toBe(1);
      expect(sarif.stream).toBe("stdout");
      expect(JSON.parse(sarif.output).version).toBe("2.1.0");

      const out = new PassThrough();
      const err = new PassThrough();
      const outChunks: string[] = [];
      const errChunks: string[] = [];
      out.on("data", (c: Buffer) => outChunks.push(c.toString()));
      err.on("data", (c: Buffer) => errChunks.push(c.toString()));
      const prevExit = process.exitCode;
      writeCliResult(sarif, out, err);
      expect(process.exitCode).toBe(1);
      process.exitCode = prevExit;
      expect(outChunks.join("")).toContain('"version": "2.1.0"');
      expect(errChunks.join("")).toBe("");
    });

    it("routes runtime and usage errors to stderr", async () => {
      const crashed = await runCliAsync(["check", "http://localhost:3000"], {
        auditUrl: async () => {
          throw new Error("net::ERR_CONNECTION_REFUSED");
        },
      });
      expect(crashed.exitCode).toBe(2); // 1.6.0: usage/runtime errors exit 2
      expect(crashed.stream).toBe("stderr");
      expect(crashed.output).toContain("ERR_CONNECTION_REFUSED");

      const usage = await runCliAsync(["check"]);
      expect(usage.stream).toBe("stderr");
    });

    it("--output writes the report file and keeps the failing exit code", async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "layout-scan-out-"));
      const file = path.join(dir, "nested", "results.sarif");
      try {
        const res = await runCliAsync(
          ["check", "http://localhost:3000", "--format=sarif", "--output", file],
          { auditUrl },
        );
        expect(res.exitCode).toBe(1);
        expect(res.output).toBe("");
        expect(res.diagnostics).toContain("FAIL");
        expect(JSON.parse(fs.readFileSync(file, "utf8")).runs[0].results).toHaveLength(1);

        const missing = await runCliAsync(["check", "http://localhost:3000", "--output"], {
          auditUrl,
        });
        expect(missing.exitCode).toBe(2); // 1.6.0: usage/runtime errors exit 2
        expect(missing.output).toContain("Missing file path for --output");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("embeds --screenshot-url images in PR comments (#4)", async () => {
      const res = await runCliAsync(
        [
          "check",
          "http://localhost:3000",
          "--pr-comment",
          "--screenshot",
          "out/shot.png",
          "--screenshot-url",
          "https://cdn.example.com/shot.png",
        ],
        { auditUrl },
      );
      expect(res.output).toContain("![Layout Scan](https://cdn.example.com/shot.png)");
      expect(res.output).not.toContain("`shot.png`");
    });
  });

  describe("SARIF (#2)", () => {
    it("normalizes React source paths to %SRCROOT%-relative URIs", () => {
      expect(normalizeSourceArtifact("/repo/app/src/Hero.tsx", "/repo/app")).toEqual({
        uri: "src/Hero.tsx",
        uriBaseId: "%SRCROOT%",
      });
      expect(normalizeSourceArtifact("http://localhost:5173/src/Hero.tsx?t=123")).toEqual({
        uri: "src/Hero.tsx",
        uriBaseId: "%SRCROOT%",
      });
      expect(
        normalizeSourceArtifact("http://localhost:5173/@fs/repo/app/src/Hero.tsx", "/repo/app"),
      ).toEqual({
        uri: "src/Hero.tsx",
        uriBaseId: "%SRCROOT%",
      });
      expect(normalizeSourceArtifact("webpack://my-app/./src/Hero.tsx")).toEqual({
        uri: "src/Hero.tsx",
        uriBaseId: "%SRCROOT%",
      });
      expect(normalizeSourceArtifact("C:\\repo\\src\\Hero.tsx", "C:/repo")).toEqual({
        uri: "src/Hero.tsx",
        uriBaseId: "%SRCROOT%",
      });
      expect(normalizeSourceArtifact("/elsewhere/Hero.tsx", "/repo")).toEqual({
        uri: "file:///elsewhere/Hero.tsx",
      });
    });

    it("adds partialFingerprints, dedupes across viewports, and maps latent stacking to note", () => {
      const latent: StackingIssue = {
        type: "stacking",
        severity: "low",
        selector: "#tip",
        zIndex: 60,
        trappedBySelector: "#card",
        trappedByReason: "opacity",
        trappedByProperty: "opacity",
        trappedByValue: "0.9",
        trappedByZIndex: "auto",
        stackingChain: [],
        message: "latent",
        suggestedFix: "portal",
      };
      const mobile = emptyReport({
        overflow: [
          overflowIssue("section:nth-of-type(2) > .hero", "http://localhost:5173/src/Hero.tsx"),
        ],
        stacking: [latent],
        totalIssues: 2,
      });
      const desktop = emptyReport({
        viewport: { width: 1280, height: 800 },
        overflow: [
          overflowIssue("section:nth-of-type(3) > .hero", "http://localhost:5173/src/Hero.tsx"),
        ],
        totalIssues: 1,
      });

      const log = formatSarif([mobile, desktop]);
      const run = log.runs[0]!;
      expect(run.results).toHaveLength(2);
      const overflow = run.results.find((r) => r.ruleId === "layout-scan/overflow")!;
      expect(overflow.properties.viewports).toEqual(["375x812", "1280x800"]);
      expect(overflow.locations[0]?.physicalLocation.artifactLocation).toEqual({
        uri: "src/Hero.tsx",
        uriBaseId: "%SRCROOT%",
      });
      expect(Object.values(overflow.partialFingerprints ?? {})[0]).toMatch(/^[0-9a-f]{16}$/);
      expect(run.originalUriBaseIds?.["%SRCROOT%"]).toBeDefined();
      expect(run.results.find((r) => r.ruleId === "layout-scan/trapped-z-index")?.level).toBe(
        "note",
      );

      expect(
        formatSarif([mobile, desktop], { dedupeAcrossViewports: false }).runs[0]!.results,
      ).toHaveLength(3);
      expect(
        formatSarif(emptyReport({ overflow: [overflowIssue("#x")] }), {
          fallbackArtifactUri: "src/app/page.tsx",
        }).runs[0]!.results[0]!.locations[0]!.physicalLocation.artifactLocation,
      ).toEqual({ uri: "src/app/page.tsx", uriBaseId: "%SRCROOT%" });
    });
  });

  describe("PR comment counts (#3)", () => {
    it("does not count sub-threshold CLS entries as issues on a passing comment", () => {
      const report = emptyReport({
        clsTotal: 0.02,
        cls: [
          {
            type: "cls",
            value: 0.02,
            startTime: 100,
            hadRecentInput: false,
            sources: [],
            message: "tiny shift",
            suggestedFix: "reserve space",
          },
        ],
        totalIssues: 1,
      });
      const md = formatGitHubPrComment(report);
      expect(md).toContain("✅ layout-scan Passed");
      expect(md).toContain("0 issues across 1 viewport (+1 informational)");
      expect(md).toContain(
        "<summary>Layout Scan Diagnostics (0 issues, 1 informational)</summary>",
      );
    });
  });

  describe("engine traversal (#6)", () => {
    it("scans open shadow roots and emits host >>> inner selectors", () => {
      const host = document.createElement("div");
      host.id = "widget";
      const shadow = host.attachShadow({ mode: "open" });
      const inner = document.createElement("div");
      inner.className = "banner";
      shadow.appendChild(inner);
      document.body.appendChild(host);
      mockRect(host, { width: 300, height: 40 });
      mockRect(inner, { width: 500, height: 40 });

      const issues = findOverflowElements(document);
      expect(issues.map((i) => i.selector)).toEqual(["#widget >>> div.banner"]);
    });

    it("defaults to maxDepth 200 so deep React trees are fully scanned", () => {
      let parent: HTMLElement = document.body;
      for (let i = 0; i < 120; i++) {
        const child = document.createElement("div");
        mockRect(child, { width: 100, height: 10 });
        parent.appendChild(child);
        parent = child;
      }
      const deep = document.createElement("div");
      deep.id = "deep-wide";
      mockRect(deep, { width: 900, height: 10 });
      parent.appendChild(deep);

      expect(scanLayout().overflow.map((i) => i.selector)).toContain("#deep-wide");
      expect(scanLayout({ maxDepth: 50 }).overflow).toHaveLength(0);
    });
  });

  describe("stacking false positives (#7)", () => {
    function buildTrap(withCompetitor: boolean): void {
      const card = document.createElement("div");
      card.id = "card";
      card.style.opacity = "0.9";
      const tip = document.createElement("div");
      tip.id = "tip";
      tip.style.position = "absolute";
      tip.style.zIndex = "60";
      card.appendChild(tip);
      document.body.appendChild(card);
      mockRect(card, { width: 300, height: 100 });
      mockRect(tip, { top: 80, width: 200, height: 60 });

      const nav = document.createElement("div");
      nav.id = "nav";
      nav.style.position = "relative";
      nav.style.zIndex = "10";
      document.body.appendChild(nav);
      // Overlaps the tooltip only when `withCompetitor`.
      mockRect(
        nav,
        withCompetitor
          ? { top: 100, width: 375, height: 60 }
          : { top: 400, width: 375, height: 60 },
      );
    }

    it("reports medium severity with competitorSelector when overlapping content paints above the trap", () => {
      buildTrap(true);
      const [issue] = findTrappedZIndexElements(document);
      expect(issue?.severity).toBe("medium");
      expect(issue?.competitorSelector).toBe("#nav");
    });

    it("downgrades latent traps to low severity and does not fail CI gates by default", async () => {
      buildTrap(false);
      const issues = findTrappedZIndexElements(document);
      expect(issues).toHaveLength(1);
      expect(issues[0]?.severity).toBe("low");
      expect(issues[0]?.message).toContain("Latent");

      const report = emptyReport({ stacking: issues, totalIssues: 1 });
      expect(isLayoutReportFailing(report)).toBe(false);
      expect(isLayoutReportFailing(report, { failOn: { latentStacking: true } })).toBe(true);

      const page: PageLike = {
        evaluate: async <R>() => report as unknown as R,
      };
      await expect(expectNoLayoutBugs(page)).resolves.toBeDefined();
      await expect(expectNoLayoutBugs(page, { failOn: { latentStacking: true } })).rejects.toThrow(
        "Layout bugs detected",
      );
    });
  });

  describe("prebuilt browser evaluator (#8)", () => {
    it("uses the build-time engine bundle instead of Function.prototype.toString()", async () => {
      const evaluator = getBrowserPageEvaluator();
      expect(evaluator.toString()).toContain("__layoutScanEngineModule");

      const expr = getBrowserAuditExpression({
        overflowTolerance: 1,
        minZIndexThreshold: 50,
        maxDepth: 200,
        waitForClsMs: 0,
      });
      const wide = document.createElement("div");
      wide.id = "cdp-wide";
      mockRect(wide, { width: 600, height: 10 });
      document.body.appendChild(wide);
      const report = (await (0, eval)(expr)) as LayoutReport;
      expect(report.overflow.map((i) => i.selector)).toContain("#cdp-wide");
    });
  });

  it("does not read the deprecated layout-shift timeline when an observer works", async () => {
    class FakeObserver {
      static supportedEntryTypes = ["layout-shift"];
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    vi.stubGlobal("PerformanceObserver", FakeObserver);
    const timeline = vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    try {
      await (0, eval)(
        getBrowserAuditExpression({
          overflowTolerance: 1,
          minZIndexThreshold: 50,
          maxDepth: 200,
          waitForClsMs: 0,
        }),
      );
      expect(timeline).not.toHaveBeenCalled();
    } finally {
      timeline.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  describe("MCP (#9, #10)", () => {
    it("answers initialize with the latest supported version for unknown client versions", async () => {
      const res = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2099-01-01" },
      });
      expect((res?.result as { protocolVersion: string }).protocolVersion).toBe("2025-11-25");
    });

    it("restricts audit_url to http/https by default with opt-in file:// and host allowlist", async () => {
      const auditUrl = vi.fn(
        async (opts: AuditUrlOptions): Promise<AuditUrlResult> => ({
          url: opts.url,
          passed: true,
          maxCls: 0.1,
          reports: [emptyReport()],
        }),
      );
      const call = (url: string, deps: Parameters<typeof handleMcpMessage>[1] = {}) =>
        handleMcpMessage(
          {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "audit_url", arguments: { url } },
          },
          { auditUrl, ...deps },
        );

      const fileDenied = (await call("file:///etc/passwd"))?.result as {
        isError: boolean;
        content: Array<{ text: string }>;
      };
      expect(fileDenied.isError).toBe(true);
      expect(fileDenied.content[0]?.text).toContain("--allow-file-urls");
      expect(auditUrl).not.toHaveBeenCalled();

      const fileAllowed = (await call("file:///tmp/page.html", { allowFileUrls: true }))
        ?.result as { isError: boolean };
      expect(fileAllowed.isError).toBe(false);

      const hostDenied = (await call("https://evil.example.com", { allowedHosts: ["localhost"] }))
        ?.result as {
        isError: boolean;
      };
      expect(hostDenied.isError).toBe(true);
      const hostAllowed = (await call("http://localhost:3000", { allowedHosts: ["localhost"] }))
        ?.result as {
        isError: boolean;
      };
      expect(hostAllowed.isError).toBe(false);
    });

    it("keeps serving after a non-object JSON-RPC line", async () => {
      const input = new PassThrough();
      const output = new PassThrough();
      const chunks: string[] = [];
      output.on("data", (c: Buffer) => chunks.push(c.toString()));
      startMcpStdioServer(input, output);
      input.write("null\n");
      input.write('{"jsonrpc":"2.0","id":7,"method":"ping"}\n');
      input.end();
      await new Promise((r) => setTimeout(r, 30));
      const lines = chunks
        .join("")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { id: unknown; error?: { code: number } });
      expect(lines[0]?.error?.code).toBe(-32600);
      expect(lines[1]?.id).toBe(7);
    });
  });

  describe("diff (#12)", () => {
    it("treats nth-of-type renumbering as unchanged and flags viewport mismatches", () => {
      const baseline = emptyReport({ overflow: [overflowIssue("main > section:nth-of-type(2)")] });
      const current = emptyReport({ overflow: [overflowIssue("main > section:nth-of-type(3)")] });
      const diff = diffLayoutReports(baseline, current);
      expect(diff.addedCount).toBe(0);
      expect(diff.unchangedCount).toBe(1);
      expect(diff.viewportMismatch).toBe(false);

      const desktop = emptyReport({ viewport: { width: 1280, height: 800 } });
      const mismatch = diffLayoutReports(baseline, desktop);
      expect(mismatch.viewportMismatch).toBe(true);
      expect(formatDiffForAgent(mismatch)).toContain("viewport mismatch");

      const sets = diffLayoutReportsByViewport([baseline, desktop], [desktop, current]);
      expect(sets.diffs.map((d) => d.viewport)).toEqual(["1280x800", "375x812"]);
      expect(sets.unmatchedBaseline).toHaveLength(0);
      expect(sets.hasRegressions).toBe(false);
    });
  });

  describe("screenshot overlay (#13)", () => {
    it("positions boxes relative to the overlay origin when <body> is offset/positioned", () => {
      const target = document.createElement("div");
      target.id = "shot-target";
      document.body.appendChild(target);
      mockRect(target, { left: 50, top: 200, width: 100, height: 40 });

      const original = HTMLElement.prototype.getBoundingClientRect;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
        this: HTMLElement,
      ) {
        if (this.id === "__test-overlay") {
          // Overlay anchored to a positioned <body> with an 8px/30px offset.
          return {
            x: 8,
            y: 30,
            left: 8,
            top: 30,
            right: 383,
            bottom: 842,
            width: 375,
            height: 812,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return original.call(this);
      });

      const rendered = injectAnnotationOverlayInBrowser({
        overlayId: "__test-overlay",
        fullPage: true,
        items: [
          {
            index: 1,
            category: "overflow",
            color: "#ef4444",
            background: "transparent",
            selector: "#shot-target",
            label: "overflow",
          },
        ],
      });
      expect(rendered).toBe(1);
      const box = document.querySelector('[data-layout-scan-overlay-item="1"]') as HTMLElement;
      expect(box.style.left).toBe("42px");
      expect(box.style.top).toBe("170px");
    });
  });
});
