import { afterEach, describe, expect, it } from "vitest";
import { formatSarif, parseBaselineReports, scanLayout } from "../index";

afterEach(() => {
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  document.documentElement.removeAttribute("style");
});
const scan = (html: string) => {
  document.body.innerHTML = html;
  for (const el of document.body.querySelectorAll("*")) {
    el.getBoundingClientRect = () => new DOMRect(0, 0, 100, 40);
  }
  return scanLayout({ checkCls: false } as never);
};

describe("captured position: fixed", () => {
  it.each([
    ["position:relative;z-index:1;transform:translateX(1px)", "transform"],
    ["opacity:.99;transform:translateX(1px)", "transform"],
    ["position:sticky;top:0;filter:blur(8px)", "filter"],
    ["position:relative;z-index:1;will-change:transform", "will-change"],
    ["will-change:transform-style", "will-change"],
    ["will-change:-webkit-transform", "will-change"],
  ])("is found behind another stacking reason: %s", (css, property) => {
    const [issue] = scan(
      `<header style="${css}"><div id="f" style="position:fixed;z-index:50">x</div></header>`,
    ).stacking;
    expect(issue).toMatchObject({ severity: "high", trappedByProperty: property });
    expect(issue!.message).toContain("is captured inside");
  });

  it.each(["will-change: opacity", "will-change: z-index", "container-type: inline-size"])(
    "not by %s",
    (css) => {
      const { stacking } = scan(
        `<div style="${css}"><div style="position:fixed;top:0">x</div></div>`,
      );
      expect(stacking).toEqual([]);
    },
  );
});

describe("overflow on body", () => {
  const sticky = '<header style="position:sticky;top:0">x</header>';
  it("applies to the viewport and does not block sticky", () => {
    document.body.style.overflowX = "hidden";
    expect(scan(sticky).sticky).toEqual([]);
  });
  it("blocks sticky when html has its own overflow", () => {
    document.body.style.overflowX = "hidden";
    document.documentElement.style.overflowX = "hidden";
    expect(scan(sticky).sticky).toHaveLength(1);
  });
});

describe("reports", () => {
  it("SARIF keeps findings on different siblings apart and still merges viewports", () => {
    const report = scan("");
    const issue = (n: number) => ({
      type: "sticky" as const,
      selector: `ul > li:nth-of-type(${n})`,
      reason: "missing-inset" as const,
      message: "m",
      suggestedFix: "f",
    });
    const a = { ...report, sticky: [issue(1), issue(2)] };
    const b = { ...a, viewport: { ...a.viewport, width: 390 } };
    const sarif = formatSarif([a, b]);
    expect(sarif.runs[0]!.results).toHaveLength(2);
    expect(sarif.runs[0]!.results[0]!.properties.viewports).toHaveLength(2);

    const list = (reports: unknown[]) =>
      formatSarif(reports as never).runs[0]!.results.map((r) => [
        r.properties.selector,
        (r.properties.viewports as string[]).length,
      ]);
    // The same element at both sizes is matched first, whatever its position in the list
    expect(list([a, { ...b, sticky: [issue(2)] }])).toEqual([
      [issue(1).selector, 1],
      [issue(2).selector, 2],
    ]);
    expect(list([{ ...a, sticky: [issue(2)] }, b])).toEqual([
      [issue(2).selector, 2],
      [issue(1).selector, 1],
    ]);
  });

  it("a damaged baseline gives the baseline error", () => {
    const report = JSON.parse(JSON.stringify(scan("")));
    expect(parseBaselineReports(report)).toHaveLength(1);
    expect(() => parseBaselineReports({ ...report, overflow: [null] })).toThrow(
      /Baseline is not a layout-scan report/,
    );
  });

  it("accounts for window.scrollX when an ignored element widens the document", () => {
    document.body.innerHTML = '<div data-layout-scan-ignore style="width:10px;height:10px"></div>';
    const ignored = document.body.querySelector("[data-layout-scan-ignore]")!;
    ignored.getBoundingClientRect = () => new DOMRect(300, 0, 200, 10);
    const origScrollWidth = Object.getOwnPropertyDescriptor(
      document.documentElement,
      "scrollWidth",
    );
    const origClientWidth = Object.getOwnPropertyDescriptor(
      document.documentElement,
      "clientWidth",
    );
    const origScrollX = Object.getOwnPropertyDescriptor(window, "scrollX");
    Object.defineProperty(document.documentElement, "scrollWidth", {
      configurable: true,
      value: 700,
    });
    Object.defineProperty(document.documentElement, "clientWidth", {
      configurable: true,
      value: 375,
    });
    Object.defineProperty(window, "scrollX", { configurable: true, value: 200 });
    try {
      expect(scanLayout({ checkCls: false } as never).overflow).toEqual([]);
    } finally {
      if (origScrollWidth) {
        Object.defineProperty(document.documentElement, "scrollWidth", origScrollWidth);
      }
      if (origClientWidth) {
        Object.defineProperty(document.documentElement, "clientWidth", origClientWidth);
      }
      if (origScrollX) {
        Object.defineProperty(window, "scrollX", origScrollX);
      }
    }
  });
});
