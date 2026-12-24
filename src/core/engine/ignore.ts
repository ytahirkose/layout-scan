import { getShadowHost } from "./dom";

export const IGNORED_TAGS: ReadonlySet<string> = new Set([
  "SCRIPT",
  "STYLE",
  "META",
  "HEAD",
  "LINK",
  "NOSCRIPT",
  "TITLE",
  "BASE",
]);

// Combined `ignoreSelectors` for the scan currently running. Only `withIgnoreSelectors` changes it,
// for the duration of one synchronous call, and restores the previous value: nested calls and calls that
// throw leave no trace.
let activeIgnoreSelector: string | null = null;

/**
 * Validates and joins user-supplied ignore selectors. Throws a descriptive error for invalid
 * selectors instead of silently ignoring them (a typo would otherwise hide nothing).
 */
export function compileIgnoreSelectors(selectors: readonly string[] | undefined): string | null {
  if (!Array.isArray(selectors)) return null;
  const cleaned = selectors
    .filter((sel): sel is string => typeof sel === "string")
    .map((sel) => sel.trim())
    .filter(Boolean);
  if (cleaned.length === 0) return null;
  for (const sel of cleaned) {
    try {
      document.createDocumentFragment().querySelector(sel);
    } catch {
      throw new Error(`[layout-scan] Invalid ignore selector: ${JSON.stringify(sel)}`);
    }
  }
  return cleaned.join(", ");
}

/** Runs `run` (synchronous) with extra ignore selectors; without any, an outer call's stay active. */
export function withIgnoreSelectors<T>(selectors: readonly string[] | undefined, run: () => T): T {
  const previous = activeIgnoreSelector;
  activeIgnoreSelector = compileIgnoreSelectors(selectors) ?? previous;
  try {
    return run();
  } finally {
    activeIgnoreSelector = previous;
  }
}

/**
 * Returns `true` if the element is non-visual metadata or explicitly marked with `data-layout-scan-ignore`.
 */
export function isIgnoredElement(el: Element | null | undefined): boolean {
  if (!el) return true;
  if (IGNORED_TAGS.has(el.tagName.toUpperCase())) return true;
  let node: Element | null = el;
  let hops = 0;
  while (node && hops < 32) {
    if (typeof node.closest === "function" && node.closest("[data-layout-scan-ignore]")) {
      return true;
    }
    if (activeIgnoreSelector && typeof node.closest === "function") {
      try {
        if (node.closest(activeIgnoreSelector)) return true;
      } catch {
        // Validated up front; ignore engines that reject a selector at match time.
      }
    }
    const rootNode: Node | null =
      typeof node.getRootNode === "function" ? node.getRootNode() : null;
    const host = getShadowHost(rootNode);
    if (!host || host === node) break;
    node = host;
    hops++;
  }
  return false;
}

/** Selector list matching everything the running scan ignores explicitly. */
export function getIgnoredSelector(): string {
  return activeIgnoreSelector
    ? `[data-layout-scan-ignore], ${activeIgnoreSelector}`
    : "[data-layout-scan-ignore]";
}
