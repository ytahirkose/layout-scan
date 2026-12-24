import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleMcpMessage, runCliAsync } from "../cli";
import {
  extractReactSource,
  formatAgentSnapshot,
  formatForAgent,
  formatGitHubAnnotations,
  formatGitHubPrComment,
  formatSarif,
  scanLayout,
  stopLayoutScan,
} from "../index";
import type { LayoutReport, OverflowIssue } from "../types";

export function mockRect(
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

export function setViewport(width: number, height = 812): void {
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(document.documentElement, "clientHeight", {
    configurable: true,
    value: height,
  });
}

const HOSTILE_STRINGS = [
  "Evil\n::error title=pwned::injected",
  "A\r\n::add-mask::secret",
  "B\u2028::warning::x",
  "C`${process.exit(1)}`</script><script>alert(1)</script>",
];

function hostileOverflowReport(componentName: string, fileName: unknown): LayoutReport {
  const issue = {
    type: "overflow",
    selector: `#w\n::error::sel`,
    overflowPx: 10,
    direction: "right",
    rect: { left: 0, right: 400, width: 400 },
    viewportWidth: 375,
    reactSource: { componentName, fileName, lineNumber: "7" },
    message: "m\n::error::msg",
    suggestedFix: "f\n::error::fix",
  } as unknown as OverflowIssue;
  return {
    url: "http://localhost/\n::error::url",
    timestamp: 1,
    viewport: { width: 375, height: 812 },
    clsTotal: 0,
    cls: [],
    overflow: [issue],
    sticky: [],
    stacking: [],
    touchTargets: [],
    contrast: [],
    totalIssues: 1,
  };
}

describe("hostile page data", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    setViewport(375);
  });
  afterEach(() => stopLayoutScan());

  it("sanitizes forged React fiber data at extraction time", () => {
    document.body.innerHTML = '<div id="w">x</div>';
    const el = document.getElementById("w") as HTMLElement;
    function Comp(): null {
      return null;
    }
    (Comp as unknown as { displayName: string }).displayName = HOSTILE_STRINGS[0] as string;
    (el as unknown as Record<string, unknown>).__reactFiber$abc = {
      type: Comp,
      _debugSource: { fileName: 12345, lineNumber: "7" },
    };
    const src = extractReactSource(el);
    expect(src?.componentName).not.toMatch(/[\r\n]/);
    expect(src?.fileName).toBeUndefined();
    expect(src?.lineNumber).toBeUndefined();
  });

  it("never throws on hostile getters in fiber objects", () => {
    document.body.innerHTML = '<div id="w">x</div>';
    const el = document.getElementById("w") as HTMLElement;
    (el as unknown as Record<string, unknown>).__reactFiber$abc = new Proxy(
      {},
      {
        get() {
          throw new Error("boom");
        },
      },
    );
    expect(() => extractReactSource(el)).not.toThrow();
  });

  it("keeps scanLayout working and agent output single-line with hostile React data", () => {
    document.body.innerHTML = '<div id="w" style="width:5000px">x</div>';
    const el = document.getElementById("w") as HTMLElement;
    mockRect(el, { width: 5000, height: 10 });
    function Comp(): null {
      return null;
    }
    (Comp as unknown as { displayName: string }).displayName = HOSTILE_STRINGS[0] as string;
    (el as unknown as Record<string, unknown>).__reactFiber$abc = {
      type: Comp,
      _debugSource: { fileName: "src/A.tsx\n::error::f", lineNumber: 3 },
    };
    const report = scanLayout({ checkContrast: false, checkTouchTargets: false });
    expect(report.overflow).toHaveLength(1);
    const text = formatForAgent(report);
    expect(text.split("\n").some((line) => line.startsWith("::"))).toBe(false);
  });

  for (const hostile of HOSTILE_STRINGS) {
    it(`formatters survive non-string fileName and never emit forged lines (${JSON.stringify(hostile.slice(0, 12))})`, () => {
      const report = hostileOverflowReport(hostile, 12345);
      expect(() => formatSarif(report, { srcRoot: "/repo" })).not.toThrow();
      const annotations = formatGitHubAnnotations(report, { srcRoot: "/repo" });
      // One finding = exactly one workflow command line; page text cannot add lines.
      expect(annotations.split("\n")).toHaveLength(1);
      expect(annotations).toMatch(/^::error /);
      for (const text of [
        formatForAgent(report),
        formatAgentSnapshot(report, { format: "text" }),
      ]) {
        expect(text.split("\n").some((line) => /^\s*::/.test(line))).toBe(false);
        expect(text).not.toMatch(/[\r\u2028]/);
      }
      const withString = hostileOverflowReport(hostile, `/repo/src/${hostile}.tsx`);
      expect(() => formatSarif(withString, { srcRoot: "/repo" })).not.toThrow();
      expect(formatGitHubAnnotations(withString, { srcRoot: "/repo" }).split("\n")).toHaveLength(1);
    });
  }
});

describe("get_ci_guard code generation", () => {
  const callGuard = (args: Record<string, unknown>) =>
    handleMcpMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_ci_guard", arguments: args },
    });

  it("rejects non-URL targetUrl payloads instead of splicing them into code", async () => {
    const res = await callGuard({
      targetUrl: `x'); require("child_process").execSync("touch /tmp/pwn"); //`,
    });
    const result = res?.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).not.toContain("page.goto(");
  });

  it("emits URLs as JSON string literals so quotes, backticks and ${} cannot break out", async () => {
    const res = await callGuard({
      targetUrl: "http://localhost:3000/a'b`${x}`</script>?q=\"",
      maxCls: 0.05,
    });
    const result = res?.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBeFalsy();
    const text = result.content[0]?.text ?? "";
    const gotoLine = text.split("\n").find((line) => line.includes("page.goto(")) ?? "";
    const literal = /page\.goto\(("(?:[^"\\]|\\.)*"), \{/.exec(gotoLine)?.[1];
    expect(literal).toBeDefined();
    expect(JSON.parse(literal as string)).toMatch(/^http:\/\/localhost:3000\//);
    expect(text).toContain("maxCls: 0.05");
  });

  it("keeps the default target", async () => {
    const res = await callGuard({});
    const text = (res?.result as { content: Array<{ text: string }> }).content[0]?.text ?? "";
    expect(text).toContain('page.goto("http://localhost:3000"');
  });
});

describe("selector generation on wide sibling lists", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    setViewport(1280);
  });

  it("keeps selectors identical for duplicate/unique sibling shapes", async () => {
    const { getSelectorPath } = await import("../index");
    document.body.innerHTML = `
      <ul id="list"><li class="a">1</li><li class="a">2</li><li class="b">3</li><li>4</li><li>5</li></ul>
      <section><p>x</p><div class="x y z">y</div><div class="x y">z</div><span>s</span></section>`;
    const lis = Array.from(document.querySelectorAll("li"));
    expect(lis.map((li) => getSelectorPath(li))).toEqual([
      "#list > li.a:nth-of-type(1)",
      "#list > li.a:nth-of-type(2)",
      "#list > li.b",
      "#list > li:nth-of-type(4)",
      "#list > li:nth-of-type(5)",
    ]);
    const divs = Array.from(document.querySelectorAll("section > div"));
    expect(divs.map((d) => getSelectorPath(d))).toEqual([
      "body > section > div.x.y:nth-of-type(1)",
      "body > section > div.x.y:nth-of-type(2)",
    ]);
  });

  it("reads each parent child list once per scan instead of once per finding (O(n), not O(n^2))", () => {
    const count = 1500;
    const main = document.createElement("main");
    for (let i = 0; i < count; i++) {
      const button = document.createElement("button");
      button.className = `btn b${i}`;
      button.textContent = "x";
      mockRect(button, {
        left: (i % 40) * 30,
        top: Math.floor(i / 40) * 30,
        width: 10,
        height: 10,
      });
      main.appendChild(button);
    }
    mockRect(main, { width: 1200, height: 1200 });
    document.body.appendChild(main);

    let childrenReads = 0;
    const proto = Object.getPrototypeOf(main) as object;
    let descriptorOwner: object | null = proto;
    let descriptor: PropertyDescriptor | undefined;
    while (descriptorOwner && !descriptor) {
      descriptor = Object.getOwnPropertyDescriptor(descriptorOwner, "children");
      descriptorOwner = Object.getPrototypeOf(descriptorOwner) as object | null;
    }
    const getter = descriptor?.get;
    expect(getter).toBeTypeOf("function");
    Object.defineProperty(main, "children", {
      configurable: true,
      get() {
        childrenReads++;
        return (getter as () => HTMLCollection).call(this);
      },
    });

    const report = scanLayout({ checkContrast: false, minTouchTargetPx: 24 });
    expect(report.touchTargets?.length).toBe(count);
    // Old implementation: one full child-list scan per reported element (>= 1500 reads).
    expect(childrenReads).toBeLessThan(10);
  });
});

describe("live CLS", () => {
  const originalPO = (globalThis as { PerformanceObserver?: unknown }).PerformanceObserver;
  let emit: ((entries: unknown[]) => void) | null = null;

  beforeEach(() => {
    document.body.innerHTML = '<div id="ad">ad</div><div id="main">m</div>';
    setViewport(1280);
    class FakePO {
      static supportedEntryTypes = ["layout-shift"];
      private readonly fn: (list: { getEntries: () => unknown[] }) => void;
      constructor(fn: (list: { getEntries: () => unknown[] }) => void) {
        this.fn = fn;
        emit = (entries) => this.fn({ getEntries: () => entries });
      }
      observe(): void {}
      disconnect(): void {}
      takeRecords(): unknown[] {
        return [];
      }
    }
    (globalThis as { PerformanceObserver?: unknown }).PerformanceObserver = FakePO;
  });

  afterEach(() => {
    stopLayoutScan();
    (globalThis as { PerformanceObserver?: unknown }).PerformanceObserver = originalPO;
    emit = null;
  });

  const rect = { x: 0, y: 0, width: 10, height: 10, top: 0, left: 0, right: 10, bottom: 10 };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 40));

  it("applies ignoreSelectors to live layout shifts in startLayoutScan", async () => {
    const { startLayoutScan } = await import("../index");
    const reports: LayoutReport[] = [];
    startLayoutScan({ overlay: false, ignoreSelectors: ["#ad"], onReport: (r) => reports.push(r) });
    const ad = document.getElementById("ad");
    const main = document.getElementById("main");
    emit?.([
      {
        value: 0.3,
        startTime: 10,
        hadRecentInput: false,
        sources: [{ node: ad, previousRect: rect, currentRect: rect }],
      },
    ]);
    await flush();
    expect(reports[reports.length - 1]?.cls).toHaveLength(0);
    expect(reports[reports.length - 1]?.clsTotal).toBe(0);
    emit?.([
      {
        value: 0.2,
        startTime: 20,
        hadRecentInput: false,
        sources: [{ node: main, previousRect: rect, currentRect: rect }],
      },
    ]);
    await flush();
    expect(reports[reports.length - 1]?.cls).toHaveLength(1);
  });

  it("observeLayoutShifts throws synchronously on an invalid ignore selector", async () => {
    const { observeLayoutShifts } = await import("../index");
    expect(() => observeLayoutShifts(() => {}, { ignoreSelectors: ["a)"] })).toThrow(
      /Invalid ignore selector/,
    );
  });

  it("caps live CLS history at 200 entries while keeping the exact session-window total", async () => {
    const { startLayoutScan, computeClsScore } = await import("../index");
    const reports: LayoutReport[] = [];
    startLayoutScan({ overlay: false, onReport: (r) => reports.push(r) });
    const all: Array<{ value: number; startTime: number }> = [];
    // One big early session, then thousands of tiny isolated shifts.
    for (let i = 0; i < 5; i++) {
      const e = { value: 0.05, startTime: 100 + i * 100 };
      all.push(e);
      emit?.([{ ...e, hadRecentInput: false, sources: [] }]);
    }
    for (let i = 0; i < 3000; i++) {
      const e = { value: 0.001, startTime: 100_000 + i * 2000 };
      all.push(e);
      emit?.([{ ...e, hadRecentInput: false, sources: [] }]);
    }
    await flush();
    const last = reports[reports.length - 1] as LayoutReport;
    expect(last.cls.length).toBeLessThanOrEqual(200);
    expect(last.clsTotal).toBe(computeClsScore(all));
    expect(last.clsTotal).toBeCloseTo(0.25, 4);
  });
});

function mockScrollBox(
  el: Element,
  sizes: { scrollWidth: number; clientWidth: number; clientLeft?: number },
): void {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: sizes.scrollWidth });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: sizes.clientWidth });
  Object.defineProperty(el, "clientLeft", { configurable: true, value: sizes.clientLeft ?? 0 });
}

describe("content & document overflow", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    setViewport(375);
    Object.defineProperty(window, "scrollX", { configurable: true, value: 0 });
    Object.defineProperty(document.documentElement, "scrollWidth", {
      configurable: true,
      value: 375,
    });
  });

  it("reports the innermost element whose text content overflows while its box fits", async () => {
    const { findOverflowElements } = await import("../index");
    document.body.innerHTML =
      '<main id="m"><article id="a"><p id="p">https://very-long-url</p><pre id="code">x</pre></article></main>';
    const main = document.getElementById("m") as HTMLElement;
    const article = document.getElementById("a") as HTMLElement;
    const p = document.getElementById("p") as HTMLElement;
    const pre = document.getElementById("code") as HTMLElement;
    for (const el of [main, article, p, pre]) mockRect(el, { left: 8, width: 359, height: 20 });
    // Scrollable overflow propagates through every overflow: visible ancestor.
    mockScrollBox(main, { scrollWidth: 862, clientWidth: 359 });
    mockScrollBox(article, { scrollWidth: 862, clientWidth: 359 });
    mockScrollBox(p, { scrollWidth: 862, clientWidth: 359 });
    mockScrollBox(pre, { scrollWidth: 600, clientWidth: 359 });

    const issues = findOverflowElements();
    expect(issues.map((i) => [i.selector, i.kind, i.overflowPx])).toEqual([
      ["#p", "content", 495],
      ["#code", "content", 233],
    ]);
    expect(issues[0]?.suggestedFix).toMatch(/overflow-wrap: anywhere/);
    expect(issues[1]?.suggestedFix).toMatch(/overflow-x: auto/);
    const report = scanLayout({ checkContrast: false, checkTouchTargets: false });
    expect(report.overflow.map((i) => i.selector)).toEqual(["#p", "#code"]);
    expect(formatForAgent(report)).toContain("#p | +495px (content:");
  });

  it("ignores content overflow inside scroll containers and non-visible overflow", async () => {
    const { findOverflowElements } = await import("../index");
    document.body.innerHTML =
      '<div id="s" style="overflow-x:auto"><p id="p">x</p></div><p id="h" style="overflow:hidden">y</p>';
    const s = document.getElementById("s") as HTMLElement;
    const p = document.getElementById("p") as HTMLElement;
    const h = document.getElementById("h") as HTMLElement;
    for (const el of [s, p, h]) mockRect(el, { left: 0, width: 375, height: 20 });
    mockScrollBox(p, { scrollWidth: 900, clientWidth: 375 });
    mockScrollBox(h, { scrollWidth: 900, clientWidth: 375 });
    expect(findOverflowElements()).toEqual([]);
  });

  it("reports a document-level finding when the page scrolls but no element is isolated", () => {
    document.body.innerHTML = '<div id="d">x</div>';
    mockRect(document.getElementById("d") as HTMLElement, { width: 300, height: 20 });
    Object.defineProperty(document.documentElement, "scrollWidth", {
      configurable: true,
      value: 500,
    });
    const report = scanLayout({ checkContrast: false, checkTouchTargets: false });
    expect(report.overflow).toHaveLength(1);
    expect(report.overflow[0]).toMatchObject({
      kind: "document",
      selector: "html",
      overflowPx: 125,
    });
    // Partial scans (root !== document) never emit the document-level finding.
    const partial = scanLayout({
      root: document.getElementById("d") as HTMLElement,
      checkContrast: false,
      checkTouchTargets: false,
    });
    expect(partial.overflow).toHaveLength(0);
  });

  it("does not emit the document-level finding when an ignored subtree is the overflowing part", () => {
    document.body.innerHTML = '<div id="d">x</div><div id="widget">w</div>';
    mockRect(document.getElementById("d") as HTMLElement, { width: 300, height: 20 });
    mockRect(document.getElementById("widget") as HTMLElement, { width: 500, height: 20 });
    Object.defineProperty(document.documentElement, "scrollWidth", {
      configurable: true,
      value: 500,
    });
    const report = scanLayout({
      checkContrast: false,
      checkTouchTargets: false,
      ignoreSelectors: ["#widget"],
    });
    expect(report.overflow).toHaveLength(0);
  });
});

describe("contrast on dark color-scheme pages", () => {
  const originalGetComputedStyle = window.getComputedStyle;
  beforeEach(() => {
    // jsdom resolves the `Canvas` system color itself, to values no browser uses (black) and
    // without looking at `matchMedia`: return it unresolved so Chromium's dark canvas applies.
    window.getComputedStyle = ((el: Element, pseudo?: string | null) =>
      el.hasAttribute("data-layout-scan-ignore")
        ? ({ backgroundColor: "Canvas" } as CSSStyleDeclaration)
        : originalGetComputedStyle.call(window, el, pseudo)) as typeof window.getComputedStyle;
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    setViewport(1280);
  });
  afterEach(() => {
    window.getComputedStyle = originalGetComputedStyle;
    document.head.innerHTML = "";
  });

  const scanText = async (color: string) => {
    const { findLowContrastElements } = await import("../index");
    document.body.innerHTML = `<p id="t" style="color:${color}">Default dark-mode text</p>`;
    mockRect(document.getElementById("t") as HTMLElement, { width: 300, height: 20 });
    return findLowContrastElements();
  };

  it("does not report light text with no background as white-on-white on dark-scheme pages", async () => {
    document.head.innerHTML = '<meta name="color-scheme" content="dark">';
    expect(await scanText("#ffffff")).toEqual([]);
    // Dark text on the dark canvas is a real problem and is still reported.
    const dark = await scanText("#222222");
    expect(dark).toHaveLength(1);
    expect(dark[0]?.backgroundColor).toBe("#121212");
    expect(document.querySelectorAll("[data-layout-scan-ignore]")).toHaveLength(0);
  });

  it('keeps the white canvas for light pages and light-preferring "light dark" pages', async () => {
    expect(await scanText("#ffffff")).toHaveLength(1);
    document.head.innerHTML = '<meta name="color-scheme" content="light dark">';
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
    })) as unknown as typeof window.matchMedia;
    try {
      expect(await scanText("#ffffff")).toHaveLength(1);
      window.matchMedia = ((query: string) => ({
        matches: query.includes("dark"),
        media: query,
      })) as unknown as typeof window.matchMedia;
      expect(await scanText("#ffffff")).toEqual([]);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});

function bigReport(count: number): LayoutReport {
  const overflow = Array.from({ length: count }, (_, i) => ({
    type: "overflow" as const,
    selector: `body > div.card.c${i} > div.inner`,
    overflowPx: 10,
    direction: "right" as const,
    rect: { left: 0, right: 385, width: 385 },
    viewportWidth: 375,
    message: `body > div.card.c${i} overflows the 375px viewport by +10px on the right edge.`,
    suggestedFix: `Constrain width (max-width: 100%, min-width: 0 on flex/grid item) or fix horizontal offset on body > div.card.c${i} > div.inner.`,
  }));
  return {
    url: "http://localhost:3000/",
    timestamp: 1,
    viewport: { width: 375, height: 812 },
    clsTotal: 0,
    cls: [],
    overflow,
    sticky: [],
    stacking: [],
    touchTargets: [],
    contrast: [],
    totalIssues: count,
  };
}

describe("bounded agent output", () => {
  it("formatForAgent caps findings per category and says how many were omitted", () => {
    const text = formatForAgent(bigReport(5000), { maxPerCategory: 10 });
    expect(text.split("\n").filter((l) => l.startsWith("- body"))).toHaveLength(10);
    expect(text).toContain("... and 4990 more");
    expect(text).toContain("5000 issue(s)");
    // Default stays unlimited (backwards compatible).
    expect(
      formatForAgent(bigReport(30))
        .split("\n")
        .filter((l) => l.startsWith("- body")),
    ).toHaveLength(30);
  });

  it("formatGitHubPrComment stays under GitHub's 65,536-char comment limit by default", async () => {
    const { formatGitHubPrComment } = await import("../index");
    const md = formatGitHubPrComment(bigReport(5000));
    expect(md.length).toBeLessThanOrEqual(60_000);
    expect(md).toContain("| 375x812 |");
    expect(md).toContain("diagnostics truncated");
    expect(md.trim().endsWith("</details>")).toBe(true);
    expect(formatGitHubPrComment(bigReport(5000), { maxChars: 10_000 }).length).toBeLessThanOrEqual(
      10_000,
    );
  });

  it("MCP audit_url lists at most 25 findings per category and caps text at 60k chars", async () => {
    const auditUrl = async () => ({
      url: "http://localhost:3000/",
      passed: false,
      maxCls: 0.1,
      reports: [bigReport(5000)],
    });
    const call = (extra: Record<string, unknown>) =>
      handleMcpMessage(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "audit_url", arguments: { url: "http://localhost:3000", ...extra } },
        },
        { auditUrl },
      );
    const text =
      ((await call({}))?.result as { content: Array<{ text: string }> }).content[0]?.text ?? "";
    expect(text.split("\n").filter((l) => l.startsWith("- body"))).toHaveLength(25);
    expect(text).toContain("Status: FAIL");
    const huge =
      ((await call({ maxPerCategory: 100000 }))?.result as { content: Array<{ text: string }> })
        .content[0]?.text ?? "";
    expect(huge.length).toBeLessThan(61_000);
    expect(huge).toContain("output truncated");
  });

  it("expectNoLayoutBugs failure messages are capped", async () => {
    const { expectNoLayoutBugs } = await import("../playwright");
    const page = { evaluate: async () => bigReport(5000), url: () => "http://localhost:3000/" };
    await expect(expectNoLayoutBugs(page as never)).rejects.toThrow(/\.\.\. and 4975 more/);
  });
});

describe("baseline-aware output formats", () => {
  const makeReport = (selectors: string[]): LayoutReport => ({
    ...bigReport(0),
    overflow: selectors.map((selector) => ({
      type: "overflow" as const,
      selector,
      overflowPx: 10,
      direction: "right" as const,
      rect: { left: 0, right: 385, width: 385 },
      viewportWidth: 375,
      message: `${selector} overflows`,
      suggestedFix: "fix",
    })),
    totalIssues: selectors.length,
  });

  const run = async (format: string, current: string[], baseline: string[]) => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { runCliAsync } = await import("../cli");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ls-bl-"));
    const file = path.join(dir, "baseline.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        url: "http://localhost:3000/",
        passed: false,
        maxCls: 0.1,
        reports: [makeReport(baseline)],
      }),
    );
    const report = makeReport(current);
    try {
      return await runCliAsync(
        ["check", "http://localhost:3000", "--baseline", file, "--format", format],
        {
          auditUrl: async () => ({
            url: "http://localhost:3000/",
            passed: report.overflow.length === 0,
            maxCls: 0.1,
            reports: [report],
          }),
        },
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it("pr-comment follows the baseline verdict and shows a New column", async () => {
    const pass = await run("pr-comment", ["#old"], ["#old"]);
    expect(pass.exitCode).toBe(0);
    expect(pass.output).toContain("## ✅ layout-scan Passed");
    expect(pass.output).toContain("| New |");
    expect(pass.output).toContain("**Baseline:** 0 new blocking issues");
    const fail = await run("pr-comment", ["#old", "#new"], ["#old"]);
    expect(fail.exitCode).toBe(1);
    expect(fail.output).toContain("## ❌ layout-scan Failed");
    expect(fail.output).toMatch(/\| 1 \| ❌ Fail \|/);
  });

  it("github annotations downgrade known findings to notices", async () => {
    const res = await run("github", ["#old", "#new"], ["#old"]);
    const lines = res.output.trim().split("\n");
    expect(lines.find((l) => l.includes("#new"))).toMatch(/^::error /);
    expect(lines.find((l) => l.includes("#old"))).toMatch(/^::notice .*\(baseline\)/);
  });

  it("sarif results carry baselineState", async () => {
    const res = await run("sarif", ["#old", "#new"], ["#old"]);
    const sarif = JSON.parse(res.output) as {
      runs: Array<{ results: Array<{ baselineState?: string; message: { text: string } }> }>;
    };
    const states = sarif.runs[0]?.results.map((r) => [
      r.message.text.split(" ")[0],
      r.baselineState,
    ]);
    expect(states).toEqual([
      ["#old", "unchanged"],
      ["#new", "new"],
    ]);
  });

  it("json output includes the baseline verdict and stays a valid baseline file", async () => {
    const { parseBaselineReports } = await import("../index");
    const res = await run("json", ["#old"], ["#old"]);
    const json = JSON.parse(res.output) as LayoutReport & {
      baseline: { passed: boolean; newBlockingIssues: number };
    };
    // Same shape as without --baseline (a single LayoutReport), plus a `baseline` key.
    expect(Array.isArray(json.overflow)).toBe(true);
    expect(json.overflow[0]?.selector).toBe("#old");
    expect(json.baseline).toMatchObject({ passed: true, newBlockingIssues: 0 });
    expect(parseBaselineReports(json)).toHaveLength(1);
    const plain = await runCliAsync(["check", "http://localhost:3000", "--format", "json"], {
      auditUrl: async () => ({
        url: "http://localhost:3000/",
        passed: false,
        maxCls: 0.1,
        reports: [makeReport(["#old"])],
      }),
    });
    const plainJson = JSON.parse(plain.output) as Record<string, unknown>;
    expect(
      Object.keys(json)
        .filter((k) => k !== "baseline")
        .sort(),
    ).toEqual(Object.keys(plainJson).sort());
  });

  it('--update-baseline --format pr-comment says "Baseline updated", never "Failed", and exits 0', async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ls-bl-up-"));
    const file = path.join(dir, "baseline.json");
    const report = makeReport(["#old"]);
    try {
      const res = await runCliAsync(
        [
          "check",
          "http://localhost:3000",
          "--baseline",
          file,
          "--update-baseline",
          "--format",
          "pr-comment",
        ],
        {
          auditUrl: async () => ({
            url: "http://localhost:3000/",
            passed: false,
            maxCls: 0.1,
            reports: [report],
          }),
        },
      );
      expect(res.exitCode).toBe(0);
      expect(res.output).toContain("## ✅ layout-scan Baseline updated");
      expect(res.output).not.toContain("Failed");
      expect(res.output).not.toContain("❌");
      expect(res.output).toContain(
        "**Baseline:** updated; 1 current blocking issue recorded as known",
      );
      expect(res.output).toContain("📝 Recorded");
      expect(fs.existsSync(file)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    // Library option directly; without it the header is unchanged.
    expect(formatGitHubPrComment(makeReport(["#a"]), { baselineUpdated: true })).toContain(
      "Baseline updated",
    );
    expect(formatGitHubPrComment(makeReport(["#a"]))).toContain("## ❌ layout-scan Failed");
  });

  it("formatters are unchanged without a baseline", () => {
    const report = makeReport(["#a"]);
    expect(formatGitHubAnnotations(report)).toMatch(/^::error /);
    expect(formatSarif(report).runs[0]?.results[0]?.baselineState).toBeUndefined();
  });
});
