import { readFileSync } from "node:fs";
import { defineConfig } from "tsdown";
import { engineSourcePlugin } from "./scripts/engine-source.mjs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  version: string;
};
const define = { __LAYOUT_SCAN_VERSION__: JSON.stringify(pkg.version) };

export default defineConfig([
  {
    entry: { index: "src/index.ts", playwright: "src/playwright.ts" },
    format: ["esm", "cjs"],
    tsconfig: "tsconfig.build.json",
    dts: true,
    minify: true,
    clean: true,
    target: "es2022",
    platform: "neutral",
    define,
    plugins: [engineSourcePlugin()],
    fixedExtension: false,
  },
  {
    entry: { cli: "src/cli.ts" },
    format: ["cjs"],
    dts: false,
    minify: true,
    clean: false,
    target: "node18",
    platform: "node",
    define,
    plugins: [engineSourcePlugin()],
    banner: { js: "#!/usr/bin/env node" },
    fixedExtension: false,
  },
]);
