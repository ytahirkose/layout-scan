import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AuditUrlOptions,
  type AuditUrlResult,
  handleMcpMessage,
  isDirectCliExecution,
  runCliAsync,
} from "../cli";
import { getBrowserAuditExpression, getBrowserPageEvaluator } from "../core/page-audit";
import { normalizeSourceArtifact } from "../core/source-artifact";
import {
  computeClsScore,
  countBlockingIssues,
  diffLayoutReports,
  extractReactSource,
  findLowContrastElements,
  findOverflowElements,
  findSmallTouchTargets,
  findTrappedZIndexElements,
  formatAgentSnapshot,
  formatDiffForAgent,
  formatForAgent,
  formatGitHubPrComment,
  formatSarif,
  getStackingContextReason,
  isLayoutReportFailing,
  scanLayout,
  startLayoutScan,
  stopLayoutScan,
} from "../index";
import type { ContrastIssue, LayoutReport, TouchTargetIssue } from "../types";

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

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace("#", "");
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function wcagRatio(hex1: string, hex2: string): number {
  const lum = (hex: string) => {
    const { r, g, b } = hexToRgb(hex);
    const lin = (c: number) => {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const l1 = lum(hex1);
  const l2 = lum(hex2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function baseReport(overrides: Partial<LayoutReport> = {}): LayoutReport {
  return {
    url: "http://localhost:3000/",
    timestamp: 1000,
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

describe("features & security audit fixes", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("style");
    document.body.removeAttribute("style");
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
    stopLayoutScan();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("Touch target size detector (WCAG 2.2 SC 2.5.8)", () => {
    it("uses 44px default on mobile/tablet (<=1024px) and 24px default on desktop (>1024px)", () => {
      const btn = document.createElement("button");
      btn.id = "medium-btn";
      btn.textContent = "Save";
      mockRect(btn, { left: 10, top: 10, width: 32, height: 32 });
      document.body.appendChild(btn);

      // Mobile (375px): 32x32 < 44 => warning (since >= 24)
      const mobileIssues = findSmallTouchTargets(document);
      expect(mobileIssues).toHaveLength(1);
      expect(mobileIssues[0]).toMatchObject({
        type: "touch-target",
        selector: "#medium-btn",
        width: 32,
        height: 32,
        minRequired: 44,
        severity: "warning",
      });
      expect(mobileIssues[0]?.suggestedFix).toContain("44x44px");

      // Tablet boundary (1024px): still 44px default
      Object.defineProperty(document.documentElement, "clientWidth", {
        configurable: true,
        value: 1024,
      });
      expect(findSmallTouchTargets(document)).toHaveLength(1);

      // Desktop (1280px): 32x32 >= 24 => passes default
      Object.defineProperty(document.documentElement, "clientWidth", {
        configurable: true,
        value: 1280,
      });
      expect(findSmallTouchTargets(document)).toEqual([]);

      // Explicit override still enforced on desktop
      const explicit = findSmallTouchTargets(document, 48);
      expect(explicit).toHaveLength(1);
      expect(explicit[0]?.minRequired).toBe(48);
      expect(explicit[0]?.severity).toBe("warning");
    });

    it("marks targets < 24px as error, detects crowding (< 24px gap), and skips nested/hidden/disabled controls", () => {
      const iconA = document.createElement("button");
      iconA.id = "icon-a";
      mockRect(iconA, { left: 10, top: 10, width: 16, height: 16 });

      const iconB = document.createElement("a");
      iconB.id = "icon-b";
      iconB.href = "/next";
      mockRect(iconB, { left: 30, top: 10, width: 16, height: 16 }); // gap = 4px (< 24)

      const farInput = document.createElement("input");
      farInput.id = "far-input";
      farInput.type = "text";
      mockRect(farInput, { left: 10, top: 120, width: 20, height: 20 }); // gap > 24px

      const hiddenInput = document.createElement("input");
      hiddenInput.type = "hidden";
      mockRect(hiddenInput, { left: 10, top: 10, width: 10, height: 10 });

      const disabledBtn = document.createElement("button");
      disabledBtn.id = "disabled-btn";
      disabledBtn.disabled = true;
      mockRect(disabledBtn, { left: 12, top: 12, width: 12, height: 12 });

      const ariaHiddenBtn = document.createElement("button");
      ariaHiddenBtn.setAttribute("aria-hidden", "true");
      mockRect(ariaHiddenBtn, { left: 14, top: 14, width: 12, height: 12 });

      const negTabDiv = document.createElement("div");
      negTabDiv.setAttribute("tabindex", "-1");
      mockRect(negTabDiv, { left: 200, top: 200, width: 10, height: 10 });

      const roleBtn = document.createElement("div");
      roleBtn.id = "role-btn";
      roleBtn.setAttribute("role", "button");
      mockRect(roleBtn, { left: 200, top: 200, width: 22, height: 22 });

      // Nested interactive inside a card must NOT be reported as crowded with its parent
      const card = document.createElement("div");
      card.id = "card-wrap";
      card.setAttribute("tabindex", "0");
      mockRect(card, { left: 10, top: 300, width: 18, height: 18 });
      const innerLink = document.createElement("a");
      innerLink.id = "inner-link";
      innerLink.setAttribute("role", "link");
      innerLink.href = "#";
      mockRect(innerLink, { left: 12, top: 302, width: 14, height: 14 });
      card.appendChild(innerLink);

      document.body.append(
        iconA,
        iconB,
        farInput,
        hiddenInput,
        disabledBtn,
        ariaHiddenBtn,
        negTabDiv,
        roleBtn,
        card,
      );

      // Attach React source metadata to verify propagation
      (iconA as unknown as Record<string, unknown>).__reactFiber$tt = {
        type: "button",
        return: {
          type: function CloseIcon() {},
          _debugSource: { fileName: "src/CloseIcon.tsx", lineNumber: 12 },
          return: null,
        },
      };

      const issues = findSmallTouchTargets(document, 44);
      const bySel = new Map(issues.map((i) => [i.selector, i]));

      expect(bySel.has("#icon-a")).toBe(true);
      expect(bySel.has("#icon-b")).toBe(true);
      expect(bySel.has("#far-input")).toBe(true);
      expect(bySel.has("#role-btn")).toBe(true);
      expect(bySel.has("#disabled-btn")).toBe(false);

      const a = bySel.get("#icon-a")!;
      expect(a.severity).toBe("error");
      expect(a.crowded).toBe(true);
      expect(a.nearestNeighborSelector).toBe("#icon-b");
      expect(a.nearestNeighborGapPx).toBe(4);
      expect(a.reactSource?.componentName).toBe("CloseIcon");
      expect(a.reactSource?.fileName).toBe("src/CloseIcon.tsx");

      // Isolated 20x20 target: < 24px but passes the WCAG 2.5.8 spacing exception => warning.
      const far = bySel.get("#far-input")!;
      expect(far.severity).toBe("warning");
      expect(far.spacingException).toBe(true);
      expect(far.crowded).toBeUndefined();
      expect(far.message).toContain("spacing exception");
      expect(a.spacingException).toBeUndefined();

      expect(bySel.get("#card-wrap")?.crowded).toBeUndefined();
      expect(bySel.get("#inner-link")?.crowded).toBeUndefined();
    });

    it("is SSR-safe when window and document are undefined", () => {
      vi.stubGlobal("window", undefined);
      vi.stubGlobal("document", undefined);
      expect(findSmallTouchTargets()).toEqual([]);
      expect(findLowContrastElements()).toEqual([]);
    });
  });

  describe("WCAG color contrast detector (SC 1.4.3)", () => {
    it("detects low contrast across rgb/rgba/modern rgb/hex/named colors with ancestor alpha compositing and emits passing suggestedColor", () => {
      // 1. Named color + white canvas fallback
      const lowNamed = document.createElement("p");
      lowNamed.id = "low-named";
      lowNamed.textContent = "Subtle caption";
      lowNamed.style.color = "lightgray"; // #d3d3d3 on #ffffff -> ~1.48:1
      lowNamed.style.fontSize = "14px";
      mockRect(lowNamed, { width: 120, height: 20 });

      // 2. High contrast text (should NOT be flagged)
      const goodText = document.createElement("p");
      goodText.id = "good-text";
      goodText.textContent = "Readable body text";
      goodText.style.color = "#111827";
      goodText.style.backgroundColor = "#ffffff";
      goodText.style.fontSize = "16px";
      mockRect(goodText, { width: 180, height: 24 });

      // 3. Large text (>= 24px) at 3.5:1 passes large threshold (3:1)
      const largePass = document.createElement("h2");
      largePass.id = "large-pass";
      largePass.textContent = "Heading";
      largePass.style.color = "#888888"; // ~3.54:1 on white (passes 3:1 large threshold)
      largePass.style.backgroundColor = "#ffffff";
      largePass.style.fontSize = "24px";
      mockRect(largePass, { width: 200, height: 32 });

      // 4. Bold large text (18.66px, bold) with ratio < 3:1 fails large threshold
      const largeBoldFail = document.createElement("h3");
      largeBoldFail.id = "large-bold-fail";
      largeBoldFail.textContent = "Light Heading";
      largeBoldFail.style.color = "#aaaaaa"; // ~2.32:1 on white
      largeBoldFail.style.fontSize = "19px";
      largeBoldFail.style.fontWeight = "700";
      mockRect(largeBoldFail, { width: 200, height: 28 });

      // 5. Ancestor alpha compositing: semi-transparent black overlay over white -> light gray
      const outer = document.createElement("div");
      outer.style.backgroundColor = "rgb(255, 255, 255)";
      const overlay = document.createElement("div");
      overlay.style.backgroundColor = "rgba(0, 0, 0, 0.5)"; // -> rgb(128,128,128)
      const inner = document.createElement("span");
      inner.id = "composited-low";
      inner.textContent = "Alpha composited";
      inner.style.color = "#999999"; // low contrast on #808080
      inner.style.fontSize = "14px";
      mockRect(inner, { width: 120, height: 20 });
      overlay.appendChild(inner);
      outer.appendChild(overlay);

      // 6. Non-solid gradient background-image should bail out (no false positive)
      const gradientHero = document.createElement("div");
      gradientHero.id = "gradient-hero";
      gradientHero.textContent = "Gradient title";
      gradientHero.style.color = "#e2e8f0";
      gradientHero.style.backgroundImage = "linear-gradient(135deg, #0369a1, #1d4ed8)";
      mockRect(gradientHero, { width: 240, height: 60 });

      // 7. Modern space-separated color syntax via mocked getComputedStyle
      const modernEl = document.createElement("span");
      modernEl.id = "modern-rgb";
      modernEl.textContent = "Modern CSS Color 4";
      mockRect(modernEl, { width: 140, height: 20 });

      // 8. Opacity 0 element should be skipped
      const invisibleEl = document.createElement("span");
      invisibleEl.id = "opacity-zero";
      invisibleEl.textContent = "Hidden";
      invisibleEl.style.color = "#eeeeee";
      invisibleEl.style.opacity = "0";
      mockRect(invisibleEl, { width: 80, height: 20 });

      document.body.append(
        lowNamed,
        goodText,
        largePass,
        largeBoldFail,
        outer,
        gradientHero,
        modernEl,
        invisibleEl,
      );

      const origGetComputed = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
        const st = origGetComputed(el, pseudo);
        if (el === modernEl) {
          return {
            display: "inline",
            visibility: "visible",
            opacity: "1",
            color: "rgb(200 200 200 / 90%)",
            backgroundColor: "rgb(255 255 255 / 100%)",
            backgroundImage: "none",
            fontSize: "14px",
            fontWeight: "400",
            getPropertyValue(prop: string) {
              if (prop === "color") return "rgb(200 200 200 / 90%)";
              if (prop === "background-color") return "rgb(255 255 255 / 100%)";
              if (prop === "background-image") return "none";
              if (prop === "font-size") return "14px";
              if (prop === "font-weight") return "400";
              if (prop === "opacity") return "1";
              return "";
            },
          } as unknown as CSSStyleDeclaration;
        }
        return st;
      });

      const issues = findLowContrastElements(document);
      const bySel = new Map(issues.map((i) => [i.selector, i]));

      expect(bySel.has("#low-named")).toBe(true);
      expect(bySel.has("#large-bold-fail")).toBe(true);
      expect(bySel.has("#composited-low")).toBe(true);
      expect(bySel.has("#modern-rgb")).toBe(true);
      expect(bySel.has("#good-text")).toBe(false);
      expect(bySel.has("#large-pass")).toBe(false);
      expect(bySel.has("#gradient-hero")).toBe(false);
      expect(bySel.has("#opacity-zero")).toBe(false);

      // Every suggestedColor MUST mathematically meet requiredRatio against backgroundColor
      for (const issue of issues) {
        expect(issue.suggestedColor).toMatch(/^#[0-9a-f]{6}$/);
        expect(
          wcagRatio(issue.suggestedColor, issue.backgroundColor),
          `Expected ${issue.suggestedColor} on ${issue.backgroundColor} >= ${issue.requiredRatio}`,
        ).toBeGreaterThanOrEqual(issue.requiredRatio);
      }

      const largeFail = bySel.get("#large-bold-fail")!;
      expect(largeFail.isLargeText).toBe(true);
      expect(largeFail.requiredRatio).toBe(3);

      const composited = bySel.get("#composited-low")!;
      expect(composited.backgroundColor).toBe("#808080");
    });
  });

  describe("Wiring: scanLayout, prebuilt bundle, verdict, formatters, diff, SARIF, snapshot, CLI & MCP", () => {
    const touchIssue: TouchTargetIssue = {
      type: "touch-target",
      selector: "#tiny-x",
      width: 16,
      height: 16,
      minRequired: 44,
      severity: "error",
      crowded: true,
      nearestNeighborSelector: "#tiny-y",
      nearestNeighborGapPx: 4,
      reactSource: { componentName: "IconBtn", fileName: "src/IconBtn.tsx", lineNumber: 22 },
      message: "#tiny-x is 16x16px",
      suggestedFix: "Increase #tiny-x hit area to at least 44x44px.",
    };
    const contrastIssue: ContrastIssue = {
      type: "contrast",
      selector: "#muted-link",
      foregroundColor: "#cbd5e1",
      backgroundColor: "#ffffff",
      contrastRatio: 1.48,
      requiredRatio: 4.5,
      fontSizePx: 14,
      isLargeText: false,
      suggestedColor: "#697483",
      textSample: "Learn more",
      reactSource: { componentName: "Footer", fileName: "src/Footer.tsx", lineNumber: 9 },
      message: "#muted-link text contrast is 1.48:1",
      suggestedFix: "Change color on #muted-link from #cbd5e1 to #697483.",
    };

    it("scanLayout honors checkTouchTargets / checkContrast / minTouchTargetPx and prebuilt bundle includes both detectors", async () => {
      const btn = document.createElement("button");
      btn.id = "bundle-btn";
      btn.textContent = "Low contrast";
      btn.style.color = "#e5e7eb";
      btn.style.backgroundColor = "#ffffff";
      btn.style.fontSize = "14px";
      mockRect(btn, { left: 0, top: 0, width: 20, height: 20 });
      document.body.appendChild(btn);

      const full = scanLayout();
      expect(full.touchTargets).toHaveLength(1);
      expect(full.contrast).toHaveLength(1);
      expect(full.totalIssues).toBe(2);

      const skipped = scanLayout({ checkTouchTargets: false, checkContrast: false });
      expect(skipped.touchTargets).toEqual([]);
      expect(skipped.contrast).toEqual([]);
      expect(skipped.totalIssues).toBe(0);

      // Default verdict MUST stay passing for backwards compatibility
      expect(isLayoutReportFailing(full)).toBe(false);
      expect(countBlockingIssues(full)).toBe(0);
      expect(isLayoutReportFailing(full, { failOn: { touchTargets: true } })).toBe(true);
      expect(countBlockingIssues(full, { failOn: { touchTargets: true, contrast: true } })).toBe(2);

      // Standalone build-time browser bundle (used by Playwright & CDP) runs both detectors
      expect(getBrowserPageEvaluator().toString()).toContain("auditPageInBrowser");
      const expr = getBrowserAuditExpression({
        overflowTolerance: 1,
        minZIndexThreshold: 50,
        maxDepth: 200,
        waitForClsMs: 0,
      });
      const bundleReport = (await (0, eval)(expr)) as LayoutReport;
      expect(bundleReport.touchTargets?.map((t) => t.selector)).toContain("#bundle-btn");
      expect(bundleReport.contrast?.map((c) => c.selector)).toContain("#bundle-btn");
    });

    it("wires touchTargets and contrast into formatForAgent, formatGitHubPrComment, formatSarif, and diffLayoutReports (1.3 baseline compatible)", () => {
      const savedV13Baseline = baseReport({ totalIssues: 0 });
      const v14Report = baseReport({
        touchTargets: [touchIssue],
        contrast: [contrastIssue],
        totalIssues: 2,
      });

      const agent = formatForAgent(v14Report);
      expect(agent).toContain("Touch: 1, Contrast: 1");
      expect(agent).toContain("## TOUCH TARGETS");
      expect(agent).toContain("[ERROR] #tiny-x");
      expect(agent).toContain("## CONTRAST");
      expect(agent).toContain("#muted-link");
      expect(agent).toContain("#697483");

      // Passing PR comment (a11y opt-in off) shows Touch/Contrast columns + informational count
      const prPass = formatGitHubPrComment(v14Report);
      expect(prPass).toContain("✅ layout-scan Passed");
      expect(prPass).toContain(
        "| Viewport | CLS | Overflow | Sticky | Stacking | Touch | Contrast | Status |",
      );
      expect(prPass).toContain("+2 informational");

      // Opted-in PR comment fails
      const prFail = formatGitHubPrComment(v14Report, {
        failOn: { touchTargets: true, contrast: true },
      });
      expect(prFail).toContain("❌ layout-scan Failed");
      expect(prFail).toContain("2 issues across 1 viewport");

      // SARIF emits all 6 rules + touch-target & contrast results
      const sarif = formatSarif(v14Report);
      expect(sarif.runs[0]!.tool.driver.rules.map((r) => r.id)).toEqual([
        "layout-scan/overflow",
        "layout-scan/broken-sticky",
        "layout-scan/trapped-z-index",
        "layout-scan/cls",
        "layout-scan/touch-target",
        "layout-scan/contrast",
      ]);
      const ttResult = sarif.runs[0]!.results.find((r) => r.ruleId === "layout-scan/touch-target")!;
      const cResult = sarif.runs[0]!.results.find((r) => r.ruleId === "layout-scan/contrast")!;
      expect(ttResult.level).toBe("error");
      expect(ttResult.properties.crowded).toBe(true);
      expect(cResult.level).toBe("error"); // 1.48 < 3
      expect(cResult.properties.suggestedColor).toBe("#697483");

      // Diff against saved 1.3 baseline JSON (touchTargets / contrast omitted)
      const diff = diffLayoutReports(savedV13Baseline, v14Report);
      expect(diff.touchTargets.added).toHaveLength(1);
      expect(diff.contrast.added).toHaveLength(1);
      expect(diff.addedCount).toBe(2);
      expect(diff.hasRegressions).toBe(true);
      const diffText = formatDiffForAgent(diff);
      expect(diffText).toContain("[touch-target] #tiny-x");
      expect(diffText).toContain("[contrast] #muted-link");
    });

    it("formatAgentSnapshot emits token-efficient text and minified JSON without rects unless requested", () => {
      const report = baseReport({
        overflow: [
          {
            type: "overflow",
            selector: "#wide",
            overflowPx: 40,
            direction: "right",
            rect: { left: 0, right: 415, width: 415 },
            viewportWidth: 375,
            reactSource: { componentName: "Banner", fileName: "src/Banner.tsx", lineNumber: 7 },
            message: "overflow",
            suggestedFix: "max-width: 100%",
          },
        ],
        touchTargets: [{ ...touchIssue, selector: "#warn-btn", severity: "warning" }, touchIssue],
        contrast: [contrastIssue],
        totalIssues: 4,
      });

      const textSnap = formatAgentSnapshot(report, { maxPerCategory: 1 });
      expect(textSnap).toContain("err:3 warn:1 note:0");
      expect(textSnap).toContain("#tiny-x"); // error prioritized over warning
      expect(textSnap).not.toContain("#warn-btn");
      expect(textSnap).toContain("... (+1 more)");
      expect(textSnap).not.toContain("rect=");
      expect(textSnap).toContain("<Banner> src/Banner.tsx:7");

      const jsonSnap = formatAgentSnapshot(report, { format: "json", includeRects: true });
      const parsed = JSON.parse(jsonSnap) as {
        counts: { total: number; error: number; warning: number };
        topIssues: { overflow: Array<{ rect?: Record<string, number> }> };
      };
      expect(jsonSnap).not.toContain("\n");
      expect(parsed.counts.total).toBe(4);
      expect(parsed.topIssues.overflow[0]?.rect).toEqual({ left: 0, right: 415, width: 415 });

      expect(formatAgentSnapshot(baseReport())).toContain("total: 0 (clean)");
    });

    it("CLI --check-a11y opts in to failing on a11y issues and MCP get_layout_snapshot enforces URL policy", async () => {
      const a11yReport = baseReport({
        touchTargets: [touchIssue],
        contrast: [contrastIssue],
        totalIssues: 2,
      });

      let seenCheckA11y: boolean | undefined;
      const a11yRes = await runCliAsync(
        ["check", "http://localhost:3000", "--mobile", "--check-a11y", "--pr-comment"],
        {
          auditUrl: async (opts: AuditUrlOptions): Promise<AuditUrlResult> => {
            seenCheckA11y = opts.checkA11y;
            return { url: opts.url, passed: false, maxCls: 0.1, reports: [a11yReport] };
          },
        },
      );
      expect(seenCheckA11y).toBe(true);
      expect(a11yRes.exitCode).toBe(1);
      expect(a11yRes.output).toContain("❌ layout-scan Failed");

      // MCP get_layout_snapshot MUST honor allowFileUrls and allowedHosts identically to audit_url
      const auditUrl = vi.fn(
        async (opts: AuditUrlOptions): Promise<AuditUrlResult> => ({
          url: opts.url,
          passed: true,
          maxCls: 0.1,
          reports: [a11yReport],
        }),
      );

      const fileDenied = await handleMcpMessage(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_layout_snapshot", arguments: { url: "file:///etc/passwd" } },
        },
        { auditUrl },
      );
      expect((fileDenied?.result as { isError: boolean }).isError).toBe(true);
      expect(auditUrl).not.toHaveBeenCalled();

      const hostDenied = await handleMcpMessage(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "get_layout_snapshot", arguments: { url: "https://evil.example" } },
        },
        { auditUrl, allowedHosts: ["localhost"] },
      );
      expect((hostDenied?.result as { isError: boolean }).isError).toBe(true);
      expect(auditUrl).not.toHaveBeenCalled();

      const okSnap = await handleMcpMessage(
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "get_layout_snapshot",
            arguments: {
              url: "http://localhost:3000",
              viewport: "mobile",
              format: "json",
              maxPerCategory: 2,
            },
          },
        },
        { auditUrl, allowedHosts: ["localhost"] },
      );
      expect((okSnap?.result as { isError: boolean }).isError).toBe(false);
      const text = (okSnap?.result as { content: Array<{ text: string }> }).content[0]!.text;
      const parsed = JSON.parse(text) as { counts: { touchTargets: number; contrast: number } };
      expect(parsed.counts.touchTargets).toBe(1);
      expect(parsed.counts.contrast).toBe(1);

      // Array arguments must not crash or inject properties
      const arrayArgs = await handleMcpMessage({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "get_layout_snapshot", arguments: ["http://localhost:3000"] },
      });
      expect((arrayArgs?.result as { isError: boolean }).isError).toBe(true);
    });
  });

  describe("Security & bug-fix regressions", () => {
    it("formatGitHubPrComment neutralizes javascript: URLs, paren/newline/backtick injection, and fence breakouts", () => {
      const report = baseReport({
        url: "https://app.test/`injected`\n## fake",
        overflow: [
          {
            type: "overflow",
            selector: "```html\n<script>alert(1)</script>\n```",
            overflowPx: 50,
            direction: "right",
            rect: { left: 0, right: 425, width: 425 },
            viewportWidth: 375,
            message: "overflow",
            suggestedFix: "fix",
          },
        ],
        totalIssues: 1,
      });

      const md = formatGitHubPrComment(report, {
        title: "Title\n## Evil",
        screenshotUrl: "javascript:alert(1)",
        screenshotArtifactName: "shot`\n.png",
      });

      expect(md).not.toContain("![Layout Scan]");
      expect(md).not.toContain("javascript:");
      expect(md).not.toContain("\n## Evil");
      expect(md).toContain("````text");
      expect(md).toContain("**URL:** `https://app.test/'injected' ## fake`");
      expect(md).toContain("`shot' .png`");

      const parenSafe = formatGitHubPrComment(report, {
        screenshotUrl: "https://cdn.example.com/a(1).png",
      });
      expect(parenSafe).toContain("![Layout Scan](https://cdn.example.com/a%281%29.png)");
    });

    it("normalizeSourceArtifact rejects .. traversal from escaping %SRCROOT%", () => {
      const escaped = normalizeSourceArtifact("/repo/app/src/../../etc/passwd", "/repo/app");
      expect(escaped.uriBaseId).toBeUndefined();
      expect(escaped.uri.startsWith("file://")).toBe(true);

      const relEscaped = normalizeSourceArtifact("../outside/Secret.tsx");
      expect(relEscaped.uriBaseId).toBeUndefined();
    });

    it("engine fixes: percentage opacity, linear stack parser, z-index applicability, fixed overflow clipping, and finite CLS", () => {
      // Percentage opacity creates a stacking context
      const el = document.createElement("div");
      const pctStyle = {
        position: "static",
        zIndex: "auto",
        opacity: "50%",
        getPropertyValue: (p: string) => (p === "opacity" ? "50%" : ""),
      } as unknown as CSSStyleDeclaration;
      expect(getStackingContextReason(el, pctStyle)?.property).toBe("opacity");

      // Pathological colon-heavy stack string parses safely and linearly
      const fiberEl = document.createElement("div");
      (fiberEl as unknown as Record<string, unknown>).__reactFiber$dos = {
        type: "div",
        _debugStack: { stack: `at Foo (${":".repeat(3000)}x)` },
        return: null,
      };
      expect(extractReactSource(fiberEl)).toBeUndefined();

      // Non-positioned opacity stacking context with leftover z-index: 999 does NOT beat trap z-index: 10
      const trapParent = document.createElement("div");
      trapParent.id = "trap-z10";
      trapParent.style.position = "relative";
      trapParent.style.zIndex = "10";
      const trapped = document.createElement("div");
      trapped.id = "trapped-modal";
      trapped.style.position = "absolute";
      trapped.style.zIndex = "99";
      trapParent.appendChild(trapped);

      const nonPosOpacity = document.createElement("div");
      nonPosOpacity.id = "non-pos-opacity";
      nonPosOpacity.style.opacity = "0.9";
      nonPosOpacity.style.zIndex = "999"; // ignored by CSS because position: static & non-flex/grid child

      document.body.append(trapParent, nonPosOpacity);
      mockRect(trapParent, { width: 200, height: 100 });
      mockRect(trapped, { width: 200, height: 100 });
      mockRect(nonPosOpacity, { width: 200, height: 100 });

      const [stackIssue] = findTrappedZIndexElements(document);
      expect(stackIssue?.severity).toBe("low");
      expect(stackIssue?.competitorSelector).toBeUndefined();

      // position: fixed is NOT clipped by ordinary overflow-x: hidden ancestor, IS clipped if ancestor has transform
      const plainClip = document.createElement("div");
      plainClip.style.overflowX = "hidden";
      const fixedUnclipped = document.createElement("div");
      fixedUnclipped.id = "fixed-unclipped";
      fixedUnclipped.style.position = "fixed";
      plainClip.appendChild(fixedUnclipped);
      mockRect(plainClip, { left: 0, width: 375, height: 100 });
      mockRect(fixedUnclipped, { left: 0, width: 500, height: 40 });

      const transformedClip = document.createElement("div");
      transformedClip.style.overflowX = "hidden";
      transformedClip.style.transform = "translateZ(0)";
      const fixedClipped = document.createElement("div");
      fixedClipped.id = "fixed-clipped";
      fixedClipped.style.position = "fixed";
      transformedClip.appendChild(fixedClipped);
      mockRect(transformedClip, { left: 0, width: 375, height: 100 });
      mockRect(fixedClipped, { left: 0, width: 500, height: 40 });

      document.body.append(plainClip, transformedClip);
      const ov = findOverflowElements(document);
      expect(ov.map((i) => i.selector)).toEqual(["#fixed-unclipped"]);

      // computeClsScore ignores non-finite values
      expect(
        computeClsScore([
          { startTime: 0, value: Number.NaN },
          { startTime: Number.POSITIVE_INFINITY, value: 0.5 },
          { startTime: 100, value: 0.08 },
        ]),
      ).toBe(0.08);
    });

    it("stopLayoutScan called inside onClsShift stops further callbacks and isDirectCliExecution checks basename", async () => {
      expect(isDirectCliExecution("/some/dir/my-cli.js", false)).toBe(false);
      expect(isDirectCliExecution("/some/dir/cli.cjs", false)).toBe(true);

      const holder: { cb: ((list: { getEntries: () => unknown[] }) => void) | null } = {
        cb: null,
      };
      class MockPO {
        static supportedEntryTypes = ["layout-shift"];
        constructor(cb: (list: { getEntries: () => unknown[] }) => void) {
          holder.cb = cb;
        }
        observe() {}
        disconnect() {}
      }
      vi.stubGlobal("PerformanceObserver", MockPO);

      const onClsShift = vi.fn(() => {
        stopLayoutScan();
      });
      startLayoutScan({ overlay: false, onClsShift });
      holder.cb?.({
        getEntries: () => [
          { value: 0.05, hadRecentInput: false, startTime: 100, sources: [] },
          { value: 0.06, hadRecentInput: false, startTime: 200, sources: [] },
        ],
      });
      await new Promise((r) => setTimeout(r, 40));
      expect(onClsShift).toHaveBeenCalledTimes(1);
    });

    it("dist/cli.cjs mcp fails closed when --allowed-hosts has missing or empty value", () => {
      const distCli = path.resolve(__dirname, "../../dist/cli.cjs");
      if (!fs.existsSync(distCli)) return;

      for (const flags of [
        ["--allowed-hosts"],
        ["--allowed-hosts", "--allow-file-urls"],
        ["--allowed-hosts="],
      ]) {
        const res = spawnSync(process.execPath, [distCli, "mcp", ...flags], {
          encoding: "utf8",
          timeout: 5_000,
        });
        expect(res.status).toBe(2); // 1.6.0: usage errors exit 2
        expect(res.stderr).toContain("--allowed-hosts requires");
      }
    });
  });
});
