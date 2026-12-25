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

/**
 * Parent in the flat tree, which is what layout and painting use: the `<slot>` an element is
 * assigned to, else `parentElement`, else the shadow host. (Closed roots do not reveal the slot.)
 */
export function getComposedParent(el: Element): Element | null {
  return el.assignedSlot ?? el.parentElement ?? getShadowHost(el.parentNode);
}

/**
 * Children in the flat tree: those of an open shadow root instead of the light children, and the
 * assigned elements of a `<slot>` instead of its fallback content.
 */
export function getComposedChildren(el: Element): ArrayLike<Element> {
  if (el.shadowRoot) return el.shadowRoot.children;
  if (el.localName === "slot") {
    const slot = el as HTMLSlotElement;
    const assigned = typeof slot.assignedElements === "function" ? slot.assignedElements() : [];
    if (assigned.length > 0) return assigned;
  }
  return el.children;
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
