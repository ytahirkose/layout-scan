import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import {
  findBrokenSticky,
  findLowContrastElements,
  findOverflowElements,
  findSmallTouchTargets,
  findTrappedZIndexElements,
  scanLayout,
  startLayoutScan,
  stopLayoutScan,
} from "../index";

// The detectors against real layout and real computed styles: nothing is mocked here.

const show = (html: string): void => {
  document.body.innerHTML = html;
};

afterEach(() => {
  stopLayoutScan();
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
});

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

describe("detectors on a phone-sized page", () => {
  it("overflow: names the wide element, not one that is clipped", async () => {
    await page.viewport(375, 812);
    show(`<div id="wide" style="width:500px;height:10px"></div>
      <div style="overflow:hidden"><div id="clipped" style="width:500px;height:10px"></div></div>`);
    const issues = findOverflowElements();
    expect(issues.map((issue) => issue.selector)).toEqual(["#wide"]);
    expect(issues[0]?.viewportWidth).toBe(375);
  });

  it("overflow: an ignored wide element stays ignored after scrolling to the right", async () => {
    await page.viewport(375, 812);
    show(
      `<div><div><div data-layout-scan-ignore style="position:absolute;width:1000px;height:10px"></div></div></div>`,
    );
    // Not walked with this depth, so only the check of the whole document can know about it.
    expect(findOverflowElements(document, 1, 2)).toEqual([]);
    window.scrollTo(1000, 0);
    expect(window.scrollX).toBeGreaterThan(600);
    expect(findOverflowElements(document, 1, 2)).toEqual([]);
  });

  it("sticky: finds the ancestor that stops it", () => {
    const list = `<div style="height:2000px"><h2 id="s" style="position:sticky;top:0">T</h2></div>`;
    show(`<div id="box" style="overflow:hidden">${list}</div>`);
    expect(findBrokenSticky()).toMatchObject([
      { selector: "#s", reason: "ancestor-overflow", blockingSelector: "#box" },
    ]);
    show(`<div id="box" style="overflow:clip">${list}</div>`);
    expect(findBrokenSticky()).toEqual([]);
  });

  it("stacking: finds the trap and what covers it", () => {
    const at = "position:absolute;top:0;left:0;width:100px;height:100px";
    show(`<div id="trap" style="${at};transform:translateX(0);z-index:1">
        <div id="menu" style="${at};z-index:9999;background:#fff">M</div></div>
      <div id="cover" style="${at};z-index:2;background:#eee">C</div>`);
    expect(findTrappedZIndexElements()).toMatchObject([
      { selector: "#menu", trappedBySelector: "#trap", competitorSelector: "#cover" },
    ]);
  });

  it("touch targets: measures the rendered box, padding included", async () => {
    await page.viewport(375, 812);
    show(`<button id="small" style="all:unset;width:20px;height:20px;display:block">x</button>
      <button id="ok" style="all:unset;width:20px;height:20px;padding:12px;display:block;margin:40px">x</button>`);
    expect(findSmallTouchTargets().map((issue) => issue.selector)).toEqual(["#small"]);
  });

  it("contrast: understands the color formats the browser keeps as they are", () => {
    show(`<p id="oklch" style="background:oklch(1 0 0);color:oklch(0.85 0 0)">Text</p>
      <p id="mix" style="background:#fff;color:color-mix(in oklab, black 20%, white)">Text</p>
      <p id="fine" style="background:#fff;color:oklch(0.3 0 0)">Text</p>`);
    expect(findLowContrastElements().map((issue) => issue.selector)).toEqual(["#oklch", "#mix"]);
  });

  it("inactive controls are exempt, also inside a disabled fieldset", () => {
    show(`<button disabled><span style="color:#ddd">A</span></button>
      <fieldset disabled><button style="color:#ddd">B</button>
      <p id="p" style="color:#ddd">C</p></fieldset>`);
    expect(findLowContrastElements().map((issue) => issue.selector)).toEqual(["#p"]);
  });
});

describe("live scan", () => {
  it("reports a real layout shift with the element that moved", async () => {
    await page.viewport(800, 600);
    show(`<div id="ad"></div><div id="content" style="height:300px;background:#ccc">Text</div>`);
    const onClsShift = vi.fn();
    const stop = startLayoutScan({ overlay: false, onClsShift });
    await frame();
    await frame();
    // Input just before a shift would excuse it.
    await new Promise((resolve) => setTimeout(resolve, 550));
    document.querySelector<HTMLElement>("#ad")!.style.height = "200px";
    await vi.waitFor(() => expect(onClsShift).toHaveBeenCalled(), 5_000);
    const [shift, report] = onClsShift.mock.calls[0]!;
    expect(shift.value).toBeGreaterThan(0);
    expect(JSON.stringify(shift.sources)).toContain("#content");
    expect(report.clsTotal).toBeGreaterThan(0);
    stop();
  });

  it("the panel fits a phone, does not report itself and goes away", async () => {
    await page.viewport(375, 812);
    show("<p>Hello</p>");
    const stop = startLayoutScan();
    const host = document.querySelector("#layout-scan-hud-root")!;
    const panel = [...host.shadowRoot!.querySelectorAll<HTMLElement>("*")].filter(
      (el) => el.getBoundingClientRect().width > 0,
    );
    expect(panel.length).toBeGreaterThan(0);
    for (const el of panel) {
      const { left, right } = el.getBoundingClientRect();
      expect(left, el.className).toBeGreaterThanOrEqual(0);
      expect(right, el.className).toBeLessThanOrEqual(375);
    }
    const report = scanLayout();
    expect([report.overflow, report.touchTargets]).toEqual([[], []]);
    stop();
    expect(document.querySelector("#layout-scan-hud-root")).toBeNull();
  });
});
