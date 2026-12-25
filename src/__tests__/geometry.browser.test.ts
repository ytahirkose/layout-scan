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

describe("slotted content is judged by the box it is rendered in", () => {
  /** An element with an open shadow root that puts `light` into the slot of `shadow`. */
  const showSlotted = (shadow: string, light: string, after = ""): void => {
    show(`<div id="host">${light}</div>${after}`);
    document.querySelector("#host")!.attachShadow({ mode: "open" }).innerHTML = shadow;
  };

  it("overflow: a carousel component clips its slides", async () => {
    await page.viewport(375, 812);
    const slides = `<div id="slide" style="flex:0 0 900px;height:10px"></div>`;
    showSlotted(`<div style="display:flex;overflow-x:auto"><slot></slot></div>`, slides);
    expect(findOverflowElements()).toEqual([]);
    showSlotted(`<div style="display:flex"><slot></slot></div>`, slides);
    expect(findOverflowElements().map((issue) => issue.selector)).toEqual(["#slide"]);
  });

  it("contrast: uses the background of the card component", () => {
    const text = `<p id="text" style="color:#fff">Text</p>`;
    showSlotted(`<div style="background:#111"><slot></slot></div>`, text);
    expect(findLowContrastElements()).toEqual([]);
    showSlotted(`<div style="background:#fff"><slot></slot></div>`, text);
    document.body.style.background = "#111";
    expect(findLowContrastElements().map((issue) => issue.selector)).toEqual(["#text"]);
  });

  it("sticky and stacking: finds a blocker inside the component", () => {
    showSlotted(
      `<div id="box" style="overflow:hidden"><slot></slot></div>`,
      `<div style="height:2000px"><h2 id="s" style="position:sticky;top:0">T</h2></div>`,
    );
    expect(findBrokenSticky()).toMatchObject([{ selector: "#s", reason: "ancestor-overflow" }]);
    const at = "position:absolute;top:0;left:0;width:100px;height:100px";
    showSlotted(
      `<div id="trap" style="${at};z-index:1"><slot></slot></div>`,
      `<div id="menu" style="${at};z-index:9999">M</div>`,
      `<div id="cover" style="${at};z-index:2">C</div>`,
    );
    expect(findTrappedZIndexElements()).toMatchObject([
      { selector: "#menu", severity: "medium", competitorSelector: "#cover" },
    ]);
  });
});

describe("working layouts are not reported", () => {
  it("sticky: scroll containers whose content happens to fit", async () => {
    await page.viewport(1280, 800);
    const head = `<div style="position:sticky;top:0;height:20px">Head</div><p>Row</p>`;
    show(`<div style="overflow-x:auto"><table style="width:100%"><tr>
        <th style="position:sticky;left:0">Name</th><td>a</td></tr></table></div>
      <div style="height:300px;overflow-y:auto">${head}</div>
      <div style="height:300px;overflow-x:hidden;overflow-y:auto">${head}</div>
      <div style="max-height:300px;overflow-y:auto">${head}</div>`);
    expect(findBrokenSticky()).toEqual([]);
  });

  it("sticky: a wrapper that grows with its content is still a blocker", () => {
    const list = `<h2 style="position:sticky;top:0">T</h2><div style="height:2000px"></div><div><p>End</p></div>`;
    show(`<div id="a" style="overflow:auto;padding-bottom:9px">${list}</div>
      <div id="b" style="overflow:auto;min-height:3000px">${list}</div>`);
    expect(findBrokenSticky().map((issue) => issue.blockingSelector)).toEqual(["#a", "#b"]);
  });

  it("contrast: text over an image or overlay that is not its ancestor", () => {
    const fill = "position:absolute;inset:0;width:100%;height:100%";
    const hero = (behind: string, rest = ""): string =>
      `<section style="position:relative;isolation:isolate;height:99px">${behind}
        <h1 style="position:relative;color:#fff">Title</h1>${rest}</section>`;
    show(`<style>.pseudo::before{content:"";${fill};background:#111}</style>
      ${hero(`<img alt="" style="${fill}">`)}
      ${hero(`<div style="${fill};background:#111"></div>`)}
      ${hero("", `<div style="${fill};background:#111;z-index:-1"></div>`)}
      <section class="pseudo" style="position:relative;height:99px">
        <h1 style="position:relative;color:#fff">Title</h1></section>
      <section style="display:grid"><div style="grid-area:1/1;background:#111"></div>
        <h1 style="grid-area:1/1;color:#fff">Title</h1></section>`);
    expect(findLowContrastElements()).toEqual([]);
  });

  it("contrast: an image next to the text or a layer above it excuses nothing", () => {
    show(`<section style="position:relative;height:99px">
        <img alt="" style="position:absolute;right:0;width:50%;height:100%">
        <p id="beside" style="color:#ddd">Text</p></section>
      <p id="below" style="color:#ddd">Text</p>
      <div style="position:fixed;inset:0;background:rgb(0 0 0/.4)"></div>`);
    expect(findLowContrastElements().map((issue) => issue.selector)).toEqual(["#beside", "#below"]);
  });

  it("overflow: an empty decoration past the left edge, but not cut off text", () => {
    const box = "position:absolute;left:-80px;width:200px;height:50px";
    show(`<div style="${box}"></div><p id="cut" style="${box}">Text</p>`);
    expect(findOverflowElements().map((issue) => issue.selector)).toEqual(["#cut"]);
  });

  it("overflow: an open popover is not clipped by the box it is written in", async () => {
    await page.viewport(375, 812);
    show(`<div style="transform:translate(0);overflow:hidden;width:200px;height:50px">
      <div id="pop" popover style="margin:0;width:3000px">Text</div></div>`);
    document.querySelector<HTMLElement>("#pop")!.showPopover();
    expect(findOverflowElements().map((issue) => issue.selector)).toEqual(["#pop"]);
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
