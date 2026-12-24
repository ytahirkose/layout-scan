import type { ViewportSpec } from "./types";

export const MOBILE_VIEWPORT: ViewportSpec = { name: "mobile", width: 375, height: 812 };

export const DESKTOP_VIEWPORT: ViewportSpec = { name: "desktop", width: 1280, height: 800 };

const MIN_VIEWPORT_PX = 100;

const MAX_VIEWPORT_PX = 10_000;

/**
 * Parses a viewport token: `mobile`, `desktop`, or `<width>x<height>` (e.g. `390x844`).
 * Returns `null` for anything else (including sizes outside 100..10000px).
 */
export function parseViewportSpec(raw: string): ViewportSpec | null {
  const token = raw.trim().toLowerCase();
  if (token === "mobile") return MOBILE_VIEWPORT;
  if (token === "desktop") return DESKTOP_VIEWPORT;
  const match = /^(\d{3,5})x(\d{3,5})$/.exec(token);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (
    width < MIN_VIEWPORT_PX ||
    height < MIN_VIEWPORT_PX ||
    width > MAX_VIEWPORT_PX ||
    height > MAX_VIEWPORT_PX
  ) {
    return null;
  }
  return { name: `${width}x${height}`, width, height };
}

/** Viewports narrower than this are emulated as mobile (meta viewport honoured, touch enabled). */
export const MOBILE_EMULATION_MAX_WIDTH = 768;
