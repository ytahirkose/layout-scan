import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AuditUrlOptions,
  type AuditUrlResult,
  handleMcpMessage,
  parseViewportSpec,
  runCliAsync,
} from "../cli";
import { getBrowserPageEvaluator } from "../core/page-audit";
import {
  compareWithBaseline,
  diffLayoutReports,
  findLowContrastElements,
  findSmallTouchTargets,
  formatGitHubAnnotations,
  parseBaselineReports,
  scanLayout,
  stopLayoutScan,
} from "../index";
import type { LayoutReport, OverflowIssue } from "../types";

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

function setViewport(width: number, height = 812): void {
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(document.documentElement, "clientHeight", {
    configurable: true,
    value: height,
  });
}

describe("review fixes", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    setViewport(375);
    Object.defineProperty(window, "scrollX", { configurable: true, value: 0 });
    Object.defineProperty(window, "pageXOffset", { configurable: true, value: 0 });
  });

  afterEach(() => {
    stopLayoutScan();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("touch targets follow WCAG 2.2 SC 2.5.8 exceptions", () => {
    it("exempts inline links inside a sentence but still reports standalone small links", () => {
      const p = document.createElement("p");
      p.append("Read our ");
      const inline = document.createElement("a");
      inline.id = "inline-link";
      inline.href = "/terms";
      inline.textContent = "terms";
      mockRect(inline, { left: 70, top: 10, width: 40, height: 18 });
      p.append(inline, " before continuing.");

      // Inline link wrapped in <strong> is still part of the sentence.
      const p2 = document.createElement("p");
      p2.append("See ");
      const strong = document.createElement("strong");
      const wrapped = document.createElement("a");
      wrapped.id = "wrapped-link";
      wrapped.href = "/docs";
      wrapped.textContent = "docs";
      mockRect(wrapped, { left: 40, top: 60, width: 30, height: 18 });
      strong.appendChild(wrapped);
      p2.append(strong, " for details.");

      const nav = document.createElement("nav");
      const standalone = document.createElement("a");
      standalone.id = "standalone-link";
      standalone.href = "/home";
      standalone.textContent = "Home";
      mockRect(standalone, { left: 10, top: 200, width: 40, height: 18 });
      nav.appendChild(standalone);

      document.body.append(p, p2, nav);

      const selectors = findSmallTouchTargets(document).map((i) => i.selector);
      expect(selectors).not.toContain("#inline-link");
      expect(selectors).not.toContain("#wrapped-link");
      expect(selectors).toContain("#standalone-link");
    });

    it("skips visually hidden (sr-only) skip links and clip-rect hidden controls", () => {
      const skip = document.createElement("a");
      skip.id = "skip-link";
      skip.href = "#main";
      skip.textContent = "Skip to content";
      skip.style.position = "absolute";
      mockRect(skip, { left: 0, top: 0, width: 1, height: 1 });

      const clipped = document.createElement("button");
      clipped.id = "clipped-btn";
      clipped.textContent = "Hidden action";
      clipped.style.position = "absolute";
      clipped.style.clip = "rect(0px, 0px, 0px, 0px)";
      mockRect(clipped, { left: 0, top: 40, width: 10, height: 10 });

      document.body.append(skip, clipped);
      expect(findSmallTouchTargets(document)).toEqual([]);
    });

    it("classifies isolated undersized targets as warnings (spacing exception) and crowded ones as errors", () => {
      // Two 16px icons whose centres are 30px apart: 24px circles do not intersect => pass AA.
      const a = document.createElement("button");
      a.id = "spaced-a";
      mockRect(a, { left: 10, top: 10, width: 16, height: 16 });
      const b = document.createElement("button");
      b.id = "spaced-b";
      mockRect(b, { left: 40, top: 10, width: 16, height: 16 });

      // Two 16px icons 4px apart => circles intersect => AA error + crowded.
      const c = document.createElement("button");
      c.id = "tight-c";
      mockRect(c, { left: 10, top: 200, width: 16, height: 16 });
      const d = document.createElement("button");
      d.id = "tight-d";
      mockRect(d, { left: 30, top: 200, width: 16, height: 16 });

      // 16px icon 2px from a large 48px button: its 12px-radius circle overlaps the button => error.
      const e = document.createElement("button");
      e.id = "near-large";
      mockRect(e, { left: 10, top: 400, width: 16, height: 16 });
      const big = document.createElement("button");
      big.id = "big";
      mockRect(big, { left: 28, top: 390, width: 48, height: 48 });

      document.body.append(a, b, c, d, e, big);
      const bySel = new Map(findSmallTouchTargets(document, 44).map((i) => [i.selector, i]));

      expect(bySel.get("#spaced-a")).toMatchObject({ severity: "warning", spacingException: true });
      expect(bySel.get("#spaced-b")).toMatchObject({ severity: "warning", spacingException: true });
      expect(bySel.get("#tight-c")).toMatchObject({
        severity: "error",
        crowded: true,
        nearestNeighborSelector: "#tight-d",
      });
      expect(bySel.get("#near-large")).toMatchObject({
        severity: "error",
        crowded: true,
        nearestNeighborSelector: "#big",
        nearestNeighborGapPx: 2,
      });
      expect(bySel.has("#big")).toBe(false);
    });
  });

  describe("contrast skips text that is not visibly rendered", () => {
    it("ignores color: transparent text and sr-only text", () => {
      const transparent = document.createElement("span");
      transparent.id = "transparent-text";
      transparent.textContent = "Image replacement";
      transparent.style.color = "transparent";
      mockRect(transparent, { width: 120, height: 20 });

      const srOnly = document.createElement("span");
      srOnly.id = "sr-only-text";
      srOnly.textContent = "Screen reader label";
      srOnly.style.color = "#eeeeee";
      srOnly.style.position = "absolute";
      srOnly.style.clip = "rect(0 0 0 0)";
      mockRect(srOnly, { width: 1, height: 1 });

      const visibleLow = document.createElement("span");
      visibleLow.id = "visible-low";
      visibleLow.textContent = "Faint caption";
      visibleLow.style.color = "#eeeeee";
      mockRect(visibleLow, { width: 120, height: 20 });

      document.body.append(transparent, srOnly, visibleLow);
      const selectors = findLowContrastElements(document).map((i) => i.selector);
      expect(selectors).toEqual(["#visible-low"]);
      expect(scanLayout().contrast?.map((i) => i.selector)).toEqual(["#visible-low"]);
    });
  });
});

describe("diff fingerprints", () => {
  it("matches a touch target whose severity was re-classified instead of reporting added + resolved", () => {
    const base = {
      url: "http://localhost/",
      timestamp: 0,
      viewport: { width: 375, height: 812 },
      clsTotal: 0,
      cls: [],
      overflow: [],
      sticky: [],
      stacking: [],
      totalIssues: 1,
    };
    const issue = {
      type: "touch-target" as const,
      selector: "#icon",
      width: 20,
      height: 20,
      minRequired: 44,
      severity: "error" as const,
      message: "m",
      suggestedFix: "f",
    };
    const diff = diffLayoutReports(
      { ...base, touchTargets: [issue] },
      { ...base, touchTargets: [{ ...issue, severity: "warning", spacingException: true }] },
    );
    expect(diff.touchTargets.added).toHaveLength(0);
    expect(diff.touchTargets.resolved).toHaveLength(0);
    expect(diff.hasRegressions).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// New features: ignoreSelectors, custom viewports, baseline gating, GitHub annotations, MCP
// ---------------------------------------------------------------------------------------------

function report(overrides: Partial<LayoutReport> = {}): LayoutReport {
  return {
    url: "http://localhost:3000/",
    timestamp: 1,
    viewport: { width: 375, height: 812 },
    clsTotal: 0,
    cls: [],
    overflow: [],
    sticky: [],
    stacking: [],
    touchTargets: [],
    contrast: [],
    totalIssues: 0,
    ...overrides,
  };
}

function overflowIssue(selector: string, reactFile?: string): OverflowIssue {
  return {
    type: "overflow",
    selector,
    overflowPx: 40,
    direction: "right",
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
    message: `${selector} overflows the 375px viewport by +40px on the right edge.`,
    suggestedFix: "Constrain width, 100%: fine",
  };
}

describe("ignoreSelectors", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    setViewport(375);
  });

  it("skips matching elements and subtrees in scanLayout and the prebuilt page evaluator", async () => {
    const widget = document.createElement("div");
    widget.id = "chat-widget";
    const inner = document.createElement("div");
    inner.id = "chat-inner";
    mockRect(inner, { left: 0, top: 0, width: 600, height: 40 });
    widget.appendChild(inner);
    const real = document.createElement("div");
    real.id = "real-wide";
    mockRect(real, { left: 0, top: 100, width: 500, height: 40 });
    mockRect(widget, { left: 0, top: 0, width: 600, height: 40 });
    document.body.append(widget, real);

    const all = scanLayout().overflow.map((i) => i.selector);
    expect(all).toContain("#chat-widget");

    const filtered = scanLayout({ ignoreSelectors: ["#chat-widget"] }).overflow.map(
      (i) => i.selector,
    );
    expect(filtered).toEqual(["#real-wide"]);

    const pageReport = await getBrowserPageEvaluator()({
      overflowTolerance: 1,
      minZIndexThreshold: 50,
      maxDepth: 200,
      waitForClsMs: 0,
      ignoreSelectors: ["#chat-widget", "  "],
    });
    expect(pageReport.overflow.map((i) => i.selector)).toEqual(["#real-wide"]);

    // A later scan without the option is not affected by the previous one.
    expect(scanLayout().overflow.map((i) => i.selector)).toContain("#chat-widget");
  });

  it("throws a descriptive error for an invalid selector", () => {
    expect(() => scanLayout({ ignoreSelectors: ["div[("] })).toThrow(/Invalid ignore selector/);
  });
});

describe("CLI: --viewport, --ignore, --baseline, --format github", () => {
  let tmpDir: string;
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "layout-scan-test-"));
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("parses custom viewports and rejects out-of-range ones", () => {
    expect(parseViewportSpec("390x844")).toEqual({ name: "390x844", width: 390, height: 844 });
    expect(parseViewportSpec("MOBILE")?.width).toBe(375);
    expect(parseViewportSpec("50x50")).toBeNull();
    expect(parseViewportSpec("20000x800")).toBeNull();
    expect(parseViewportSpec("390 x 844")).toBeNull();
  });

  it("passes custom viewports and ignore selectors to the auditor", async () => {
    const calls: AuditUrlOptions[] = [];
    const auditUrl = async (options: AuditUrlOptions): Promise<AuditUrlResult> => {
      calls.push(options);
      return { url: options.url, passed: true, maxCls: 0.1, reports: [report()] };
    };
    const res = await runCliAsync(
      [
        "check",
        "http://localhost:3000",
        "--viewport",
        "390x844,768x1024",
        "--viewport=390x844",
        "--ignore",
        "#chat",
        "--ignore=.ad-slot",
      ],
      { auditUrl },
    );
    expect(res.exitCode).toBe(0);
    expect(calls[0]?.viewports?.map((v) => v.name)).toEqual(["390x844", "768x1024"]);
    expect(calls[0]?.ignoreSelectors).toEqual(["#chat", ".ad-slot"]);

    await runCliAsync(["check", "http://localhost:3000", "--mobile", "--viewport", "1440x900"], {
      auditUrl,
    });
    expect(calls[1]?.viewports?.map((v) => v.name)).toEqual(["mobile", "1440x900"]);

    const bad = await runCliAsync(["check", "http://localhost:3000", "--viewport", "huge"], {
      auditUrl,
    });
    expect(bad.exitCode).toBe(2); // 1.6.0: usage/runtime errors exit 2
    expect(bad.output).toContain("Invalid --viewport value: huge");
  });

  it("writes a baseline, then fails only on NEW blocking findings", async () => {
    const baselineFile = path.join(tmpDir, "nested", "baseline.json");
    let current = report({ overflow: [overflowIssue(".legacy")], totalIssues: 1 });
    const auditUrl = async (options: AuditUrlOptions): Promise<AuditUrlResult> => ({
      url: options.url,
      passed: false,
      maxCls: 0.1,
      reports: [current],
    });

    const missing = await runCliAsync(
      ["check", "http://localhost:3000", "--baseline", baselineFile],
      { auditUrl },
    );
    expect(missing.exitCode).toBe(2); // 1.6.0: usage/runtime errors exit 2
    expect(missing.output).toContain("baseline file not found");

    const noFile = await runCliAsync(["check", "http://localhost:3000", "--update-baseline"], {
      auditUrl,
    });
    expect(noFile.exitCode).toBe(2);
    expect(noFile.output).toContain("--update-baseline requires --baseline");

    const update = await runCliAsync(
      ["check", "http://localhost:3000", "--baseline", baselineFile, "--update-baseline"],
      { auditUrl },
    );
    expect(update.exitCode).toBe(0);
    expect(update.diagnostics).toContain("Baseline updated");
    expect(parseBaselineReports(JSON.parse(fs.readFileSync(baselineFile, "utf8")))).toHaveLength(1);

    // Same legacy issue => passes against the baseline even though the plain verdict fails.
    const same = await runCliAsync(["check", "http://localhost:3000", "--baseline", baselineFile], {
      auditUrl,
    });
    expect(same.exitCode).toBe(0);
    expect(same.output).toContain("## BASELINE");
    expect(same.diagnostics).toContain("Baseline PASS: 0 new blocking finding(s)");

    // A new overflow appears => fails.
    current = report({
      overflow: [overflowIssue(".legacy"), overflowIssue(".new-banner")],
      totalIssues: 2,
    });
    const regressed = await runCliAsync(
      ["check", "http://localhost:3000", "--baseline", baselineFile],
      { auditUrl },
    );
    expect(regressed.exitCode).toBe(1);
    expect(regressed.output).toContain(".new-banner");
    expect(regressed.diagnostics).toContain("Baseline FAIL: 1 new blocking finding(s)");

    fs.writeFileSync(baselineFile, '{"not":"a report"}');
    const corrupt = await runCliAsync(
      ["check", "http://localhost:3000", "--baseline", baselineFile],
      { auditUrl },
    );
    expect(corrupt.exitCode).toBe(2);
    expect(corrupt.output).toContain("not a layout-scan report");
  });

  it("emits GitHub Actions annotations with --format github", async () => {
    const auditUrl = async (options: AuditUrlOptions): Promise<AuditUrlResult> => ({
      url: options.url,
      passed: false,
      maxCls: 0.1,
      reports: [report({ overflow: [overflowIssue(".hero")], totalIssues: 1 })],
    });
    const res = await runCliAsync(["check", "http://localhost:3000", "--format", "github"], {
      auditUrl,
    });
    expect(res.exitCode).toBe(1);
    expect(res.stream).toBe("stdout");
    expect(res.output).toMatch(/^::error title=layout-scan overflow \(375x812\)::\.hero overflows/);
  });
});

describe("compareWithBaseline / parseBaselineReports / formatGitHubAnnotations", () => {
  it("ignores persisting issues, respects opt-in a11y categories, and judges unmatched viewports fully", () => {
    const base = [report({ overflow: [overflowIssue(".legacy")] })];
    const touch = {
      type: "touch-target" as const,
      selector: "#icon",
      width: 20,
      height: 20,
      minRequired: 44,
      severity: "error" as const,
      message: "m",
      suggestedFix: "f",
    };
    const current = [
      report({ overflow: [overflowIssue(".legacy")], touchTargets: [touch] }),
      report({ viewport: { width: 1280, height: 800 }, overflow: [overflowIssue(".desk")] }),
    ];
    const plain = compareWithBaseline(base, [current[0]!]);
    expect(plain.passed).toBe(true); // new touch target is not blocking unless opted in
    const a11y = compareWithBaseline(base, [current[0]!], { failOn: { touchTargets: true } });
    expect(a11y).toMatchObject({ passed: false, newBlockingIssues: 1 });
    const withDesktop = compareWithBaseline(base, current);
    expect(withDesktop.newBlockingIssues).toBe(1);
    expect(withDesktop.setDiff.unmatchedCurrent).toHaveLength(1);

    // CLS: fails only when it both regressed and exceeds maxCls.
    const clsEntry = {
      type: "cls" as const,
      value: 0.3,
      startTime: 10,
      hadRecentInput: false,
      sources: [],
      message: "m",
      suggestedFix: "f",
    };
    const clsBase = [report({ clsTotal: 0.28, cls: [clsEntry] })];
    expect(compareWithBaseline(clsBase, [report({ clsTotal: 0.3, cls: [clsEntry] })]).passed).toBe(
      true,
    );
    expect(
      compareWithBaseline([report()], [report({ clsTotal: 0.3, cls: [clsEntry] })]).passed,
    ).toBe(false);
  });

  it("parses every JSON shape layout-scan writes", () => {
    const r = report();
    expect(parseBaselineReports(r)).toHaveLength(1);
    expect(parseBaselineReports([r, r])).toHaveLength(2);
    expect(
      parseBaselineReports({ url: "x", passed: true, maxCls: 0.1, reports: [r] }),
    ).toHaveLength(1);
    expect(() => parseBaselineReports([])).toThrow(/not a layout-scan report/);
    expect(() => parseBaselineReports(null)).toThrow(/not a layout-scan report/);
  });

  it("escapes workflow-command data, maps repo-relative React files, orders errors first, and caps output", () => {
    const issue = overflowIssue(".hero", "/repo/src/Hero.tsx");
    issue.message = "line1\nline2 100% :: done";
    const out = formatGitHubAnnotations(
      report({
        overflow: [issue],
        contrast: [
          {
            type: "contrast",
            selector: ".muted",
            foregroundColor: "#aaaaaa",
            backgroundColor: "#ffffff",
            contrastRatio: 2.32,
            requiredRatio: 4.5,
            fontSizePx: 14,
            isLargeText: false,
            suggestedColor: "#767676",
            textSample: "x",
            message: "contrast",
            suggestedFix: "fix",
          },
        ],
      }),
      { srcRoot: "/repo" },
    ).split("\n");
    expect(out[0]).toBe(
      "::error file=src/Hero.tsx,line=12,col=3,title=layout-scan overflow (375x812)::line1%0Aline2 100%25 :: done Fix: Constrain width, 100%25: fine",
    );
    expect(out[1]).toMatch(/^::warning title=layout-scan contrast/);

    const many = report({ overflow: Array.from({ length: 5 }, (_, i) => overflowIssue(`.o${i}`)) });
    const capped = formatGitHubAnnotations(many, { maxAnnotations: 2 }).split("\n");
    expect(capped).toHaveLength(3);
    expect(capped[2]).toContain("3 more finding(s) omitted");
    // No srcRoot => absolute paths cannot be mapped onto the diff, so no file= property.
    expect(
      formatGitHubAnnotations(report({ overflow: [overflowIssue(".x", "/abs/A.tsx")] })),
    ).not.toContain("file=");
  });
});

describe("MCP hardening and new arguments", () => {
  const okAuditor =
    (calls: AuditUrlOptions[], finalUrl?: string) =>
    async (options: AuditUrlOptions): Promise<AuditUrlResult> => {
      calls.push(options);
      return {
        url: options.url,
        passed: true,
        maxCls: 0.1,
        reports: [report({ url: finalUrl ?? options.url })],
      };
    };

  it("clamps waitForClsMs, accepts WIDTHxHEIGHT viewports and ignore selectors", async () => {
    const calls: AuditUrlOptions[] = [];
    const res = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "audit_url",
          arguments: {
            url: "http://localhost:3000",
            waitForClsMs: 1e9,
            viewport: "390x844",
            ignore: ["#chat", 42, "  "],
          },
        },
      },
      { auditUrl: okAuditor(calls) },
    );
    expect((res?.result as { isError: boolean }).isError).toBe(false);
    expect(calls[0]?.waitForClsMs).toBe(30_000);
    expect(calls[0]?.viewports).toEqual([{ name: "390x844", width: 390, height: 844 }]);
    expect(calls[0]?.ignoreSelectors).toEqual(["#chat"]);

    const bad = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "get_layout_snapshot",
          arguments: { url: "http://localhost:3000", viewport: "tiny" },
        },
      },
      { auditUrl: okAuditor(calls) },
    );
    expect((bad?.result as { isError: boolean }).isError).toBe(true);
    expect(JSON.stringify(bad)).toContain("invalid viewport");
  });

  it("discards reports when the page redirected outside --allowed-hosts", async () => {
    const calls: AuditUrlOptions[] = [];
    const res = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "audit_url", arguments: { url: "http://localhost:3000" } },
      },
      {
        auditUrl: okAuditor(calls, "http://169.254.169.254/latest/meta-data/"),
        allowedHosts: ["localhost"],
      },
    );
    const text = JSON.stringify(res);
    expect((res?.result as { isError: boolean }).isError).toBe(true);
    expect(text).toContain("redirected to host");
    expect(text).not.toContain("meta-data/ —");

    const fileRedirect = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "get_layout_snapshot", arguments: { url: "http://localhost:3000" } },
      },
      { auditUrl: okAuditor(calls, "file:///etc/passwd") },
    );
    expect((fileRedirect?.result as { isError: boolean }).isError).toBe(true);

    const sameHost = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "audit_url", arguments: { url: "http://localhost:3000" } },
      },
      { auditUrl: okAuditor(calls, "http://LOCALHOST:3000/login"), allowedHosts: ["localhost"] },
    );
    expect((sameHost?.result as { isError: boolean }).isError).toBe(false);
  });

  it("advertises read-only tool annotations", async () => {
    const res = await handleMcpMessage({ jsonrpc: "2.0", id: 6, method: "tools/list" });
    const tools = (
      res?.result as { tools: Array<{ name: string; annotations?: Record<string, unknown> }> }
    ).tools;
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
    }
  });
});

describe("formatForAgent spacing exception note", () => {
  it("marks well-spaced undersized targets as AA-passing", async () => {
    const { formatForAgent } = await import("../index");
    const text = formatForAgent(
      report({
        totalIssues: 1,
        touchTargets: [
          {
            type: "touch-target",
            selector: "#lonely",
            width: 16,
            height: 16,
            minRequired: 44,
            severity: "warning",
            spacingException: true,
            message: "m",
            suggestedFix: "f",
          },
        ],
      }),
    );
    expect(text).toContain(
      "[WARN] #lonely | 16x16px (< 44px) | WCAG AA ok via 24px spacing exception",
    );
  });
});
