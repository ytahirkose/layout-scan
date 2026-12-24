// Build-time helper: bundles `src/core/engine/` into a standalone IIFE string so the
// browser-side audit evaluator never depends on `Function.prototype.toString()` of code
// that consumers' bundlers, minifiers, or coverage instrumentation may have rewritten.
import { fileURLToPath } from "node:url";
import { build } from "rolldown";

export const ENGINE_SOURCE_VIRTUAL_ID = "virtual:layout-scan-engine-source";
export const ENGINE_GLOBAL_NAME = "__layoutScanEngineModule";

const entryPath = fileURLToPath(new URL("../src/core/engine-browser-entry.ts", import.meta.url));

/** Returns the bundled engine IIFE source (`var __layoutScanEngineModule = (function() { ... })();`). */
export async function bundleEngineSource() {
  const { output } = await build({
    input: entryPath,
    platform: "browser",
    transform: { target: "es2020" },
    write: false,
    logLevel: "silent",
    output: {
      format: "iife",
      name: ENGINE_GLOBAL_NAME,
      exports: "named",
      comments: false,
      minify: true,
    },
  });
  const prefix = `var ${ENGINE_GLOBAL_NAME} = `;
  // The minifier drops the spaces around `=`.
  const code = output[0]?.code.replace(`var ${ENGINE_GLOBAL_NAME}=`, prefix);
  if (!code?.startsWith(prefix)) {
    throw new Error("[layout-scan build] Failed to bundle the browser engine source.");
  }
  return code;
}

async function virtualModuleCode() {
  // Not a plain string literal: Rolldown inlines constant strings at every use, which would put
  // several copies of the ~115 kB engine into each bundle.
  return `export default [${JSON.stringify(await bundleEngineSource())}].join('');\n`;
}

/** Rollup-style plugin (tsdown, Vite, Vitest) resolving `virtual:layout-scan-engine-source`. */
export function engineSourcePlugin() {
  const resolvedId = `\0${ENGINE_SOURCE_VIRTUAL_ID}`;
  return {
    name: "layout-scan-engine-source",
    resolveId(id) {
      return id === ENGINE_SOURCE_VIRTUAL_ID ? resolvedId : null;
    },
    load(id) {
      return id === resolvedId ? virtualModuleCode() : null;
    },
  };
}
