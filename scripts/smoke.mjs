// Smoke test of the built package (no test runner), for every Node version in `engines`.
// Usage: npm run build && npm run smoke
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { version } = require("../package.json");

for (const [format, main, playwright] of [
  ["esm", await import("layout-scan"), await import("layout-scan/playwright")],
  ["cjs", require("layout-scan"), require("layout-scan/playwright")],
]) {
  for (const name of ["scanLayout", "startLayoutScan", "compareWithBaseline", "formatForAgent"]) {
    assert.equal(typeof main[name], "function", `${format}: ${name}`);
  }
  assert.equal(typeof playwright.expectNoLayoutBugs, "function", `${format}: expectNoLayoutBugs`);
  assert.deepEqual(main.findOverflowElements(), [], `${format}: works without a DOM`);
}

const cli = fileURLToPath(new URL("../dist/cli.cjs", import.meta.url));
assert.ok(readFileSync(cli, "utf8").startsWith("#!/usr/bin/env node\n"));
const run = (args, input = "") =>
  execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", input });
assert.equal(run(["--version"]).trim(), `layout-scan v${version}`);
assert.match(run(["check", "--help"]), /--allow-http-errors/);
const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
assert.match(run(["mcp"], `${request}\n`), /"audit_url"/);
// An unknown option must stop the server instead of starting it without the limit.
assert.notEqual(
  spawnSync(process.execPath, [cli, "mcp", "--allowed-host", "x"], { input: "" }).status,
  0,
);

console.log(`layout-scan dist smoke OK on Node ${process.versions.node}`);
