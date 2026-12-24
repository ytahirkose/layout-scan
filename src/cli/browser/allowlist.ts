/** `host:port` (or `scheme:`) label of a refused URL, for warnings; never the path or query. */
export function blockedRequestLabel(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (
      u.protocol === "http:" ||
      u.protocol === "https:" ||
      u.protocol === "ws:" ||
      u.protocol === "wss:"
    ) {
      const port = u.port || (u.protocol === "https:" || u.protocol === "wss:" ? "443" : "80");
      return `${u.hostname}:${port}`;
    }
    return u.protocol;
  } catch {
    return "(invalid URL)";
  }
}

/**
 * Hosts Chrome contacts on its own (updates, sign-in, variations, model downloads), refused by the
 * egress proxy on every run. They are left out of the warning, which is about the page: requests
 * of the page itself are reported by the page-level guard before they reach the proxy.
 */
const BROWSER_SERVICE_HOST =
  /^(?:(?:clients\d*|accounts|android\.clients|safebrowsing|mtalk|www)\.google\.com|www\.gstatic\.com|(?:[\w-]+-pa|update|safebrowsing|content-autofill)\.googleapis\.com|(?:redirector|edgedl\.me)\.gvt1\.com):(?:80|443)$/;

/** Whether a label recorded by the egress proxy is Chrome's own background traffic. */
export function isBrowserServiceLabel(label: string): boolean {
  return BROWSER_SERVICE_HOST.test(label);
}

/** Warning line summarizing requests refused by the allowlist, or `null` when none were. */
export function formatBlockedWarning(total: number, labels: readonly string[]): string | null {
  if (total <= 0) return null;
  const unique = [...new Set(labels.map((l) => sanitizeLabel(l)))];
  const shown = unique.slice(0, 5);
  const more = unique.length > shown.length ? `, +${unique.length - shown.length} more` : "";
  return `${total} request(s) to unlisted hosts were refused by --allowed-hosts (${shown.join(", ")}${more}). If the page needs them (fonts, CSS, APIs), add those hosts; otherwise the audited layout may differ from production.`;
}

function sanitizeLabel(label: string): string {
  return label.replace(/[^\w.:\-[\]()]/g, "").slice(0, 100);
}

type CdpSend = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/**
 * Builds the `Fetch.requestPaused` handler used for the network allowlist. Every paused request
 * is answered exactly once — continued when allowed, failed with `BlockedByClient` otherwise —
 * even if the guard throws (fail closed), so no request can hang the page.
 */
export function createRequestPausedHandler(
  send: CdpSend,
  isAllowed: (url: string) => boolean,
  onBlocked?: (url: string) => void,
): (params: unknown) => void {
  return (params: unknown) => {
    const event = (params ?? {}) as { requestId?: unknown; request?: { url?: unknown } };
    if (typeof event.requestId !== "string") return;
    const requestId = event.requestId;
    const requestUrl = typeof event.request?.url === "string" ? event.request.url : "";
    let allowed = false;
    try {
      allowed = isAllowed(requestUrl) === true;
    } catch {
      allowed = false;
    } finally {
      if (!allowed) {
        try {
          onBlocked?.(requestUrl);
        } catch {
          // never let a logging callback skip the reply
        }
      }
      void send(
        allowed ? "Fetch.continueRequest" : "Fetch.failRequest",
        allowed ? { requestId } : { requestId, errorReason: "BlockedByClient" },
      ).catch(() => undefined);
    }
  };
}
