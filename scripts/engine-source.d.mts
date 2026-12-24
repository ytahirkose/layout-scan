export declare const ENGINE_SOURCE_VIRTUAL_ID: string;
export declare const ENGINE_GLOBAL_NAME: string;
export declare function bundleEngineSource(): Promise<string>;
/** Rollup-style plugin object, structurally accepted by tsdown, Vite and Vitest. */
export declare function engineSourcePlugin(): {
  name: string;
  resolveId(id: string): string | null;
  load(id: string): Promise<string> | null;
};
