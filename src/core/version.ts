declare const __LAYOUT_SCAN_VERSION__: string | undefined;

/**
 * Current package version injected via `tsdown` build-time `define` with fallback for Vitest/Node.
 */
export const LAYOUT_SCAN_VERSION: string =
  typeof __LAYOUT_SCAN_VERSION__ !== "undefined" ? __LAYOUT_SCAN_VERSION__ : "1.7.6";
