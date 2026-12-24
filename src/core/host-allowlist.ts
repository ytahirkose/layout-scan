/**
 * Host allowlist used by `layout-scan mcp --allowed-hosts` (Node side only).
 *
 * Entries are hostnames, IP addresses or `host:port`. They are normalized with the WHATWG URL
 * parser (lowercase, IDN → punycode, numeric IPv4 forms → dotted quad, IPv6 without brackets),
 * so `user@host`, IDN and numeric spellings of a URL cannot impersonate an allowed host.
 * Wildcards are not supported and are rejected with an error instead of silently never matching.
 */

export interface AllowedHost {
  /** Normalized hostname (IPv6 without brackets). */
  host: string;
  /** Port restriction; absent = any port. */
  port?: number;
}

const DEFAULT_PORTS: Record<string, number> = {
  "http:": 80,
  "ws:": 80,
  "https:": 443,
  "wss:": 443,
};

function normalizeHostname(host: string): string | null {
  const bare = host.replace(/^\[|\]$/g, "");
  if (!bare) return null;
  try {
    const bracketed = bare.includes(":") ? `[${bare}]` : bare;
    const parsed = new URL(`http://${bracketed}/`);
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.port) return null;
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    // After WHATWG normalization a host is ASCII (IDN → punycode): letters, digits, '.', '-', '_'
    // (container/service names), or an IPv6 literal. Anything else (`=`, `!`, `$`, ...) is a typo.
    if (!/^[a-z0-9._-]+$/.test(hostname) && !(bare.includes(":") && /^[0-9a-f:.]+$/.test(hostname)))
      return null;
    return hostname || null;
  } catch {
    return null;
  }
}

/** Parses one allowlist entry; throws a descriptive error for malformed or wildcard entries. */
export function parseAllowedHost(raw: string): AllowedHost {
  const entry = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const fail = (why: string): never => {
    throw new Error(
      `Invalid --allowed-hosts entry ${JSON.stringify(raw)}: ${why}. Use a hostname, an IP address or host:port, e.g. localhost,127.0.0.1:3000 (wildcards such as *.example.com are not supported; list each host).`,
    );
  };
  if (!entry) fail("empty entry");
  if (entry.includes("*")) fail("wildcards are not supported");
  if (/[\s/@?#\\]/.test(entry) || entry.includes("://")) fail("expected a host, not a URL");
  let host: string;
  let portText: string | undefined;
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(entry);
  if (bracketed) {
    host = bracketed[1] as string;
    portText = bracketed[2];
  } else if ((entry.match(/:/g) ?? []).length >= 2) {
    host = entry; // bare IPv6 literal without port
  } else {
    const m = /^([^:]+)(?::(\d+))?$/.exec(entry);
    if (!m) return fail("malformed port");
    host = m[1] as string;
    portText = m[2];
  }
  const normalized = normalizeHostname(host);
  if (!normalized) return fail("not a valid hostname or IP address");
  if (portText !== undefined) {
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return fail("port must be 1-65535");
    return { host: normalized, port };
  }
  return { host: normalized };
}

/** Parses and de-duplicates a list of allowlist entries (throws on the first invalid entry). */
export function parseAllowedHosts(hosts: readonly string[]): AllowedHost[] {
  const out: AllowedHost[] = [];
  for (const raw of hosts) {
    if (typeof raw === "string" && !raw.trim()) continue;
    const parsed = parseAllowedHost(raw);
    if (!out.some((e) => e.host === parsed.host && e.port === parsed.port)) out.push(parsed);
  }
  return out;
}

/** Canonical string form of an entry: `host`, `host:port`, `[v6]:port` or bare `v6`. */
export function formatAllowedHost(entry: AllowedHost): string {
  if (entry.port === undefined) return entry.host;
  return `${entry.host.includes(":") ? `[${entry.host}]` : entry.host}:${entry.port}`;
}

/** Normalizes allowlist entries to their canonical string form (throws on invalid entries). */
export function normalizeHostList(hosts: readonly string[]): string[] {
  return parseAllowedHosts(hosts).map(formatAllowedHost);
}

/** Whether `hostname:port` (already parsed) is allowed by `entries`. */
export function isHostAllowed(
  entries: readonly AllowedHost[],
  hostname: string,
  port: number,
): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return entries.some((e) => e.host === host && (e.port === undefined || e.port === port));
}

/**
 * `file://server/share` and `file:////server/share` name another machine (a UNC path on Windows):
 * opening one would start an SMB connection outside the egress proxy.
 */
export function isRemoteFileUrl(url: URL): boolean {
  return (
    url.protocol === "file:" && (url.hostname !== "" || /^\/(?:\/|%5c|%2f)/i.test(url.pathname))
  );
}

/**
 * Returns a predicate deciding whether the browser may request `url` under a host allowlist:
 * `data:`/`blob:`/`about:` are local and always allowed; `http(s):`/`ws(s):` only for listed
 * hosts (and ports, when an entry has one); `file:` only with `allowFileUrls` and
 * without a remote host; every other
 * scheme is blocked. An empty allowlist allows every http(s)/ws(s) host.
 */
export function createRequestGuard(
  allowedHosts: readonly string[],
  allowFileUrls = false,
): (url: string) => boolean {
  const entries = parseAllowedHosts(allowedHosts);
  return (rawUrl: string): boolean => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return false;
    }
    switch (parsed.protocol) {
      case "data:":
      case "blob:":
      case "about:":
        return true;
      case "file:":
        return allowFileUrls && !isRemoteFileUrl(parsed);
      case "http:":
      case "https:":
      case "ws:":
      case "wss:": {
        if (entries.length === 0) return true;
        const port = parsed.port ? Number(parsed.port) : (DEFAULT_PORTS[parsed.protocol] ?? 0);
        return isHostAllowed(entries, parsed.hostname, port);
      }
      default:
        return false;
    }
  };
}
