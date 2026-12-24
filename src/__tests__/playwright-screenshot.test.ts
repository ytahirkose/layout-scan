// The Playwright code path with a fake `playwright` package resolved from the working directory:
// every step without a Playwright timeout of its own must be bounded (R4-M1), downloads are
// refused (R4-M2) and Playwright's signal handlers are off so layout-scan's own run (R4-L1).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as cli from "../cli";

const FAKE_PLAYWRIGHT = `
const calls = (globalThis.__fakePw = { launch: [], newPage: [], closed: [] });
const report = { url: 'http://fake.test/', timestamp: 1, viewport: { width: 375, height: 812 }, clsTotal: 0, cls: [], overflow: [], sticky: [], stacking: [], totalIssues: 0 };
const never = () => new Promise(() => {});
module.exports.chromium = {
  launch: async (opts) => {
    calls.launch.push(opts);
    return {
      newPage: async (opts) => {
        calls.newPage.push(opts);
        let evaluations = 0;
        return {
          goto: async () => ({ status: () => 200 }),
          url: () => 'http://fake.test/',
          // 1st call: the audit (answers); later calls: the screenshot overlay (never answers)
          evaluate: async () => (evaluations++ === 0 ? report : never()),
          screenshot: never,
          close: async () => { calls.closed.push('page'); },
        };
      },
      close: async () => { calls.closed.push('browser'); },
    };
  },
};
`;

const cwd = process.cwd();
let tmp = "";
afterEach(() => {
  vi.useRealTimers();
  process.chdir(cwd);
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  tmp = "";
});

describe("Playwright path with a page that blocks the screenshot step", () => {
  it("fails after the step deadline, closes page and browser, and sets safe launch/page options", async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ls-fakepw-"));
    const pkg = path.join(tmp, "node_modules", "playwright");
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(
      path.join(pkg, "package.json"),
      '{"name":"playwright","version":"0.0.0","main":"index.js"}',
    );
    fs.writeFileSync(path.join(pkg, "index.js"), FAKE_PLAYWRIGHT);
    fs.writeFileSync(path.join(tmp, "package.json"), '{"name":"t","private":true}');
    process.chdir(tmp);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let outcome: unknown = "pending";
    const run = cli
      .auditUrlWithBrowser({
        url: "http://fake.test/",
        viewports: [{ name: "mobile", width: 375, height: 812 }],
        captureScreenshot: true,
        waitForClsMs: 0,
      })
      .then(
        () => (outcome = "resolved"),
        (error: Error) => (outcome = error),
      );
    // Bounded by real time (Date is not faked), not by a step count: on a slow CI runner loading the
    // fake package from disk takes longer than a few hundred ticks, and the clock must keep moving.
    const started = Date.now();
    while (outcome === "pending" && Date.now() - started < 20_000) {
      await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(500);
    }
    await run;
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toMatch(
      /Timed out after 30000 ms capturing the annotated screenshot/,
    );

    const calls = (
      globalThis as unknown as {
        __fakePw: {
          launch: Record<string, unknown>[];
          newPage: Record<string, unknown>[];
          closed: string[];
        };
      }
    ).__fakePw;
    expect(calls.closed).toEqual(["page", "browser"]);
    expect(calls.launch[0]).toMatchObject({
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
    expect(calls.newPage[0]).toMatchObject({ acceptDownloads: false });
  });
});
