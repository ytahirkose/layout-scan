import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';
import { engineSourceEsbuildPlugin } from './scripts/engine-source.mjs';

const pkg = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version: string };

const define = {
  __LAYOUT_SCAN_VERSION__: JSON.stringify(pkg.version),
};

export default defineConfig([
  {
    entry: {
      index: 'src/index.ts',
      playwright: 'src/playwright.ts',
    },
    format: ['esm', 'cjs'],
    dts: true,
    clean: true,
    sourcemap: false,
    treeshake: true,
    splitting: false,
    target: 'es2022',
    define,
    esbuildPlugins: [engineSourceEsbuildPlugin()],
  },
  {
    entry: {
      cli: 'src/cli.ts',
    },
    format: ['cjs'],
    dts: false,
    clean: false,
    sourcemap: false,
    treeshake: true,
    splitting: false,
    target: 'node18',
    platform: 'node',
    define,
    esbuildPlugins: [engineSourceEsbuildPlugin()],
    banner: {
      js: '#!/usr/bin/env node',
    },
  },
]);
