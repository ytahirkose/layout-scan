export function attachNonEnumerable<T extends object, K extends PropertyKey>(
  target: T,
  key: K,
  value: unknown,
): void {
  if (value === undefined || value === null) return;
  try {
    Object.defineProperty(target, key, {
      value,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  } catch {
    // Ignore non-extensible objects
  }
}

export function makeElementWeakRef(el: Element | null | undefined): WeakRef<Element> | undefined {
  if (!el || typeof WeakRef === "undefined") return undefined;
  try {
    return new WeakRef(el);
  } catch {
    return undefined;
  }
}

/**
 * Returns `true` when executing in a browser DOM environment.
 */
export function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

/** Returns the shadow host when `node` is the top of an open/closed shadow tree. */
export function getShadowHost(node: Node | null | undefined): Element | null {
  if (node?.nodeType !== 11) return null;
  const host = (node as ShadowRoot).host;
  return host && host.nodeType === 1 ? host : null;
}

/** Flat-tree-ish parent: `parentElement`, or the shadow host for top-level shadow children. */
export function getComposedParent(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  return getShadowHost(el.parentNode);
}

// `:disabled` also covers controls inside `<fieldset disabled>`.
export const DISABLED_CONTROL_SELECTOR =
  'button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled="true"]';

/** Size of the layout viewport without scrollbars. */
export function getLayoutViewport(): { width: number; height: number } {
  return {
    width: document.documentElement?.clientWidth || window.innerWidth || 0,
    height: document.documentElement?.clientHeight || window.innerHeight || 0,
  };
}
