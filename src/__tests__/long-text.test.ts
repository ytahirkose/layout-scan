import { afterEach, expect, it, vi } from "vitest";
import {
  type AnnotationOverlayInput,
  injectAnnotationOverlayInBrowser,
} from "../core/screenshot-overlay";
import { normalizeRoot } from "../core/source-artifact";

// In Node, where a regex that is quadratic in these texts takes 20 s. The Chrome used by the
// browser tests runs them quickly, so there they would prove nothing.

const MANY = 200_000;

function quickly<T>(fn: () => T): T {
  const start = performance.now();
  const result = fn();
  expect(performance.now() - start).toBeLessThan(2_000);
  return result;
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

it("a source root with very many slashes is cheap", () => {
  expect(normalizeRoot("/repo//")).toBe("/repo");
  const root = `${"/".repeat(MANY)}x`;
  expect(quickly(() => normalizeRoot(root))).toBe(root);
});

it("a selector with very many spaces is cheap to mark in a screenshot", () => {
  const selector = `a${" ".repeat(MANY)}b`;
  // Only the parsing of the selector is measured, not the selector engine of happy-dom.
  const query = vi.spyOn(document, "querySelector").mockReturnValue(null);
  const input = {
    overlayId: "test-overlay",
    fullPage: false,
    items: [{ selector, label: "x", color: "red" }],
  } as unknown as AnnotationOverlayInput;
  expect(quickly(() => injectAnnotationOverlayInBrowser(input))).toBe(0);
  expect(query).toHaveBeenCalledWith(selector);
});
