import { getShadowHost } from "./dom";
import type { SiblingCache, SiblingIndex } from "./types";

function escapeSelectorIdent(ident: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(ident);
  }
  return ident.replace(/([^\w-])/g, "\\$1");
}

function getClassPrefix(node: Element): string[] {
  const rawClass =
    typeof node.className === "string"
      ? node.className
      : typeof node.getAttribute === "function"
        ? (node.getAttribute("class") ?? "")
        : "";
  return rawClass.trim().split(/\s+/).filter(Boolean).slice(0, 2);
}

function classSignature(tagName: string, classList: readonly string[]): string {
  return `${tagName}|${classList.join(" ")}`;
}

function buildSiblingIndex(container: ParentNode & Node): SiblingIndex {
  const tagCounts = new Map<string, number>();
  const signatureCounts = new Map<string, number>();
  const positions = new Map<Element, number>();
  const children = container.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child) continue;
    const tagCount = (tagCounts.get(child.tagName) ?? 0) + 1;
    tagCounts.set(child.tagName, tagCount);
    positions.set(child, tagCount);
    const sig = classSignature(child.tagName, getClassPrefix(child));
    signatureCounts.set(sig, (signatureCounts.get(sig) ?? 0) + 1);
  }
  return { tagCounts, signatureCounts, positions };
}

/** `getSelectorPath` with the sibling statistics of a scan. */
export function buildSelectorPath(
  el: Element | null | undefined,
  shadowHops: number,
  siblingCache?: SiblingCache,
): string {
  if (!el) return "unknown";

  const parts: string[] = [];
  let current: Element | null = el;
  let steps = 0;

  while (current && current.nodeType === 1 && steps < 4) {
    const tag = current.tagName.toLowerCase();

    if (current.id) {
      parts.unshift(`#${escapeSelectorIdent(current.id)}`);
      break;
    }

    let segment = tag;
    const classList = getClassPrefix(current);

    if (classList.length > 0) {
      segment += classList.map((cls) => `.${escapeSelectorIdent(cls)}`).join("");
    }

    const siblingContainer = current.parentNode as (ParentNode & Node) | null;
    if (siblingContainer && "children" in siblingContainer && tag !== "html" && tag !== "body") {
      let index = siblingCache?.get(siblingContainer);
      if (!index) {
        index = buildSiblingIndex(siblingContainer);
        siblingCache?.set(siblingContainer, index);
      }
      const hasDuplicateSiblingSegment =
        classList.length === 0
          ? (index.tagCounts.get(current.tagName) ?? 0) > 1
          : (index.signatureCounts.get(classSignature(current.tagName, classList)) ?? 0) > 1;

      if (hasDuplicateSiblingSegment) {
        segment += `:nth-of-type(${index.positions.get(current) ?? 1})`;
      }
    }

    parts.unshift(segment);
    if (tag === "body" || tag === "html") break;
    current = current.parentElement;
    steps++;
  }

  const localPath = parts.join(" > ") || el.tagName.toLowerCase();
  const rootNode: Node | null = typeof el.getRootNode === "function" ? el.getRootNode() : null;
  const host = getShadowHost(rootNode);
  if (host && shadowHops < 8) {
    // `>>>` marks an open shadow-root boundary (resolved by the screenshot overlay helper).
    return `${buildSelectorPath(host, shadowHops + 1, siblingCache)} >>> ${localPath}`;
  }
  return localPath;
}

/**
 * Builds a readable, concise CSS selector path identifying the given element (using `CSS.escape`
 * and `:nth-of-type(N)` disambiguation when sibling elements share the same tag and class prefix).
 */
export function getSelectorPath(el: Element | null | undefined): string {
  // Public: takes only the element, so `elements.map(getSelectorPath)` works.
  return buildSelectorPath(el, 0);
}
