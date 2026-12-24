// 1.7.0 engine fixes that need real browser geometry and computed styles.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cli = path.join(root, "dist/cli.cjs");
const hasBrowser = [
  process.env.LAYOUT_SCAN_BROWSER_PATH,
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].some((file) => file && fs.existsSync(file));
const runnable = hasBrowser && fs.existsSync(cli) && typeof globalThis.WebSocket === "function";
if (process.env.LAYOUT_SCAN_E2E === "1" && !runnable) {
  throw new Error("LAYOUT_SCAN_E2E=1 but no browser or built CLI was found.");
}

function audit(file) {
  return new Promise((resolve, reject) => {
    const url = file.startsWith("http") ? file : pathToFileURL(file).href;
    const child = spawn(process.execPath, [
      cli,
      "check",
      url,
      "--viewport",
      "1280x800",
      "--check-a11y",
      "--json",
    ]);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => {
      stdout += c;
    });
    child.stderr.on("data", (c) => {
      stderr += c;
    });
    child.on("close", (code) => {
      try {
        resolve({ code, report: JSON.parse(stdout) });
      } catch {
        reject(new Error(`exit ${code}: ${stderr}`));
      }
    });
  });
}
const fixture = (name) => path.join(root, "test/fixtures", name);

describe.skipIf(!fs.existsSync(cli))("built bundles", () => {
  it.each(["cli.cjs", "playwright.js", "playwright.cjs"])(
    "%s embeds the engine source once",
    (file) => {
      const code = fs.readFileSync(path.join(root, "dist", file), "utf8");
      expect(code.split("var __layoutScanEngineModule = ")).toHaveLength(2);
    },
  );
});

describe.skipIf(!runnable).concurrent("1.7.0 in a real browser", () => {
  it("does not report working layouts", async () => {
    const { code, report } = await audit(fixture("v17-healthy.html"));
    const { overflow, sticky, stacking, contrast, touchTargets } = report;
    expect({ overflow, sticky, stacking, contrast, touchTargets }).toEqual({
      overflow: [],
      sticky: [],
      stacking: [],
      contrast: [],
      touchTargets: [],
    });
    expect(code).toBe(0);
  });

  it("reports outer traps, fixed captors, faded groups and escaped absolute boxes", async () => {
    const { report } = await audit(fixture("v17-broken.html"));
    expect(report.stacking.find((i) => i.selector === "#popover")).toMatchObject({
      severity: "medium",
      trappedBySelector: "#outer",
      competitorSelector: "#cover",
    });
    expect(report.stacking.find((i) => i.selector === "#fixed")).toMatchObject({
      severity: "high",
      trappedByProperty: "content-visibility",
    });
    expect(report.overflow.map((i) => i.selector)).toEqual(["#escaped"]);
    const contrast = Object.fromEntries(report.contrast.map((i) => [i.selector, i]));
    expect(contrast["#group"]).toMatchObject({
      backgroundColor: "#808080",
      foregroundColor: "#ffffff",
    });
    expect(contrast["#faded"].suggestedColor).toBe("#1b1b1b");
    expect(contrast["#hopeless"].suggestedFix).toContain("Raise the opacity");
  });

  it("does not report top-layer content, boxes without containment or contained overflow", async () => {
    for (const name of ["v171-healthy.html", "v171-fade-in.html"]) {
      const { code, report } = await audit(fixture(name));
      expect({
        name,
        code,
        total: report.totalIssues,
        stacking: report.stacking,
        overflow: report.overflow,
      }).toEqual({
        name,
        code: 0,
        total: 0,
        stacking: [],
        overflow: [],
      });
    }
  });

  it("sees traps behind display: contents, ignores invisible overlays, measures real hit areas", async () => {
    const { report } = await audit(fixture("v171-broken.html"));
    const stacking = Object.fromEntries(report.stacking.map((i) => [i.selector, i]));
    expect(stacking["#popover"]).toMatchObject({
      severity: "medium",
      competitorSelector: "#cover",
    });
    expect(stacking["#popover"].stackingChain[0]).toMatchObject({
      selector: "#item",
      zIndex: "1",
      numericZIndex: 1,
    });
    expect(stacking["#latent"].severity).toBe("low");
    expect(report.touchTargets.map((i) => i.selector).sort()).toEqual(["#link", "#second"]);
  });

  it("fails a page whose load event never fires", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/never.js") return;
      res.setHeader("content-type", "text/html");
      res.end('<!doctype html><script src="/never.js"></script><div style="width:3000px">x</div>');
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address();
      await expect(audit(`http://127.0.0.1:${port}/`)).rejects.toThrow(
        /exit 2: .*did not finish loading/,
      );
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }, 60_000);

  it("audits thousands of nested stacking contexts in linear time", async () => {
    const row =
      '<div style="transform:translateX(0);height:20px"><b style="position:absolute;z-index:60">a</b><i>b</i></div>';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "layout-scan-v17-"));
    try {
      const file = path.join(dir, "many.html");
      fs.writeFileSync(
        file,
        `<!doctype html><meta name="viewport" content="width=device-width">${row.repeat(3000)}`,
      );
      const { report } = await audit(file); // 1.6.4: 60 s evaluation timeout
      expect(report.stacking).toHaveLength(3000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
