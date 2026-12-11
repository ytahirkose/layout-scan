import type { Plugin } from 'esbuild';

export declare const ENGINE_SOURCE_VIRTUAL_ID: string;
export declare const ENGINE_GLOBAL_NAME: string;
export declare function bundleEngineSource(): string;
export declare function engineSourceEsbuildPlugin(): Plugin;
export declare function engineSourceVitePlugin(): {
  name: string;
  resolveId(id: string): string | null;
  load(id: string): string | null;
};
