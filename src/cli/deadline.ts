import { evaluatePageWithPageLike, type PageAuditInput } from "../core/page-audit";
import type { LayoutReport, PageLike } from "../types";

/** Limit for the `load` event of the audited page (Playwright and the Chrome/Edge fallback). */
export const PAGE_LOAD_TIMEOUT_MS = 30_000;

/**
 * Longest wait, after `load`, for the page's network to go idle (no request for 500 ms). Apps that
 * import their code dynamically render well after `load`: audited earlier, the empty shell passes.
 * Bounded because pages that poll or stream are never idle.
 */
export const NETWORK_IDLE_TIMEOUT_MS = 5_000;

/**
 * How long the in-page audit may run before the call fails: the requested CLS wait plus 60 s
 * (the same bound on the CDP fallback and the Playwright path).
 * @internal
 */
export function auditDeadlineMs(input: { waitForClsMs?: number }): number {
  return (input.waitForClsMs ?? 0) + 60_000;
}

/**
 * `evaluatePageWithPageLike` with a deadline. Playwright's `page.evaluate` has no timeout, so a
 * page whose main thread never yields (an endless loop after load) would otherwise hang the CLI
 * and every later call of the MCP server. The caller closes the page afterwards.
 * @internal
 */
export async function evaluateWithDeadline(
  page: PageLike,
  auditInput: PageAuditInput,
  timeoutMs: number = auditDeadlineMs(auditInput),
): Promise<LayoutReport> {
  return withDeadline(
    evaluatePageWithPageLike(page, auditInput),
    timeoutMs,
    "evaluating the layout audit in the page (is its main thread blocked?)",
  );
}

/**
 * Rejects when `promise` has not settled after `ms` (the timer is always cleared). Used for every
 * Playwright call that has no timeout of its own, so a hostile page cannot hang the CLI or the
 * MCP server.
 * @internal
 */
export async function withDeadline<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms ${what}.`)), ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Limits for Playwright steps without a timeout of their own. */
export const PW_STEP_TIMEOUT_MS = 30_000;

export const PW_CLOSE_TIMEOUT_MS = 10_000;
