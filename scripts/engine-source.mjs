// Build-time helper: bundles `src/core/engine.ts` into a standalone IIFE string so the
// browser-side audit evaluator never depends on `Function.prototype.toString()` of code
// that consumers' bundlers, minifiers, or coverage instrumentation may have rewritten.
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';

export const ENGINE_SOURCE_VIRTUAL_ID = 'virtual:layout-scan-engine-source';
export const ENGINE_GLOBAL_NAME = '__layoutScanEngineModule';

const entryPath = fileURLToPath(new URL('../src/core/engine-browser-entry.ts', import.meta.url));

let cached = null;

/** Returns the bundled engine IIFE source (`var __layoutScanEngineModule = (() => { ... })();`). */
export function bundleEngineSource() {
  if (cached) return cached;
  const result = buildSync({
    entryPoints: [entryPath],
    bundle: true,
    format: 'iife',
    globalName: ENGINE_GLOBAL_NAME,
    platform: 'browser',
    target: 'es2020',
    write: false,
    minify: false,
    legalComments: 'none',
    logLevel: 'silent',
  });
  const file = result.outputFiles?.[0];
  if (!file || !file.text.includes(ENGINE_GLOBAL_NAME)) {
    throw new Error('[layout-scan build] Failed to bundle the browser engine source.');
  }
  cached = file.text;
  return cached;
}

function virtualModuleCode() {
  return `export default ${JSON.stringify(bundleEngineSource())};\n`;
}

/** esbuild / tsup plugin resolving `virtual:layout-scan-engine-source`. */
export function engineSourceEsbuildPlugin() {
  return {
    name: 'layout-scan-engine-source',
    setup(build) {
      build.onResolve({ filter: /^virtual:layout-scan-engine-source$/ }, (args) => ({
        path: args.path,
        namespace: 'layout-scan-engine-source',
      }));
      build.onLoad({ filter: /.*/, namespace: 'layout-scan-engine-source' }, () => ({
        contents: virtualModuleCode(),
        loader: 'js',
      }));
    },
  };
}

/** Vite / Vitest plugin resolving `virtual:layout-scan-engine-source`. */
export function engineSourceVitePlugin() {
  const resolvedId = `\0${ENGINE_SOURCE_VIRTUAL_ID}`;
  return {
    name: 'layout-scan-engine-source',
    resolveId(id) {
      return id === ENGINE_SOURCE_VIRTUAL_ID ? resolvedId : null;
    },
    load(id) {
      if (id !== resolvedId) return null;
      cached = null; // always rebuild in dev/test so engine edits are picked up
      return virtualModuleCode();
    },
  };
}
