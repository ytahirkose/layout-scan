import dns from "node:dns";
import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { type AllowedHost, isHostAllowed } from "./host-allowlist";

/**
 * Loopback HTTP(S)/WebSocket forward proxy that enforces the `--allowed-hosts` allowlist for the
 * whole headless browser (Node side, zero dependencies). Chrome is launched with
 * `--proxy-server=<this> --proxy-bypass-list=<-loopback>`, so every network request of every
 * target — page, out-of-process iframes, dedicated/shared/service workers, `fetch`, WebSockets —
 * goes through here and is refused unless its host (and port, when the entry has one) is listed.
 *
 * The allowlist is name-based: an allowed name is resolved by the OS when connecting and the
 * resulting address is not filtered (list IP addresses to restrict by address). `localhost` and
 * `*.localhost` always resolve to loopback (127.0.0.1, then ::1), like in Chrome.
 */
export interface EgressProxy {
  /** `http://127.0.0.1:<port>` */
  url: string;
  /** `host:port` of refused requests (first 200, for diagnostics). */
  blocked: string[];
  /** Total number of refused requests. */
  blockedCount(): number;
  /** Number of open sockets (client and upstream); for tests. */
  openSockets(): number;
  close(): Promise<void>;
}

export interface EgressProxyOptions {
  /** Idle timeout for tunnels and upstream sockets, in ms. Defaults to 120000. */
  idleTimeoutMs?: number;
}

/** Same limit as Chrome (Node's default of 16 KB would turn large cookies / CSP headers into errors). */
const MAX_HEADER_SIZE = 256 * 1024;
const MAX_BLOCKED_LOG = 200;
const DEFAULT_IDLE_TIMEOUT_MS = 120_000;

/** RFC 9110 §7.6.1 hop-by-hop fields (plus the legacy proxy ones), never forwarded. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function stripHopByHop(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const listed = new Set(
    String(headers.connection ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
  const out: http.OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (value === undefined || HOP_BY_HOP.has(key) || listed.has(key)) continue;
    out[name] = value;
  }
  return out;
}

function isLocalhostName(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost");
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number,
) => void;

/** `dns.lookup` that maps `localhost` / `*.localhost` to loopback on every platform. */
function loopbackAwareLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: LookupCallback,
): void {
  if (isLocalhostName(hostname.toLowerCase())) {
    const all: dns.LookupAddress[] = [
      { address: "127.0.0.1", family: 4 },
      { address: "::1", family: 6 },
    ];
    const wanted =
      options.family === 6 ? all.slice(1) : options.family === 4 ? all.slice(0, 1) : all;
    if (options.all) callback(null, wanted);
    else callback(null, wanted[0]?.address ?? "127.0.0.1", wanted[0]?.family ?? 4);
    return;
  }
  dns.lookup(hostname, options, callback as never);
}

/** Connection options: happy-eyeballs across IPv4/IPv6 (Node >= 18.13) with the loopback-aware lookup. */
function connectOptions(host: string, port: number) {
  return {
    host,
    port,
    lookup: loopbackAwareLookup as unknown as net.LookupFunction,
    autoSelectFamily: true,
  };
}

function parseAuthority(
  authority: string,
  defaultPort: number,
): { host: string; port: number } | null {
  try {
    const parsed = new URL(`http://${authority}`);
    if (parsed.username || parsed.password) return null;
    return {
      host: parsed.hostname.replace(/^\[|\]$/g, ""),
      port: parsed.port ? Number(parsed.port) : defaultPort,
    };
  } catch {
    return null;
  }
}

function refuse(socket: Duplex): void {
  try {
    socket.end(
      "HTTP/1.1 403 Forbidden\r\nX-Layout-Scan-Blocked: 1\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
    );
  } catch {
    socket.destroy();
  }
}

/** Destroys both sides of a pipe when either one closes or errors. */
function bind(a: Duplex, b: Duplex): void {
  const kill = (): void => {
    a.destroy();
    b.destroy();
  };
  a.once("close", kill);
  b.once("close", kill);
  a.on("error", kill);
  b.on("error", kill);
}

/** Starts the proxy on an ephemeral loopback port. */
export function startEgressProxy(
  entries: readonly AllowedHost[],
  options: EgressProxyOptions = {},
): Promise<EgressProxy> {
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const blocked: string[] = [];
  let blockedTotal = 0;
  const sockets = new Set<Duplex>();
  let closing = false;
  const track = (socket: Duplex): void => {
    if (closing) {
      socket.destroy();
      return;
    }
    if (sockets.has(socket)) return;
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    const withTimeout = socket as Duplex & { setTimeout?: (ms: number, cb: () => void) => void };
    withTimeout.setTimeout?.(idleTimeoutMs, () => socket.destroy());
  };
  const allow = (
    target: { host: string; port: number } | null,
  ): target is { host: string; port: number } => {
    const ok = target !== null && isHostAllowed(entries, target.host, target.port);
    if (!ok) {
      blockedTotal++;
      if (blocked.length < MAX_BLOCKED_LOG) {
        blocked.push(
          target
            ? `${target.host.includes(":") ? `[${target.host}]` : target.host}:${target.port}`
            : "(unparsable)",
        );
      }
    }
    return ok;
  };

  const server = http.createServer({ maxHeaderSize: MAX_HEADER_SIZE }, (req, res) => {
    // Plain-HTTP proxy requests use the absolute form: GET http://host:port/path HTTP/1.1
    let target: URL;
    try {
      target = new URL(req.url ?? "");
    } catch {
      res.writeHead(400, { "x-layout-scan-blocked": "1" });
      res.end();
      return;
    }
    const authority = target.protocol === "http:" ? parseAuthority(target.host, 80) : null;
    if (!allow(authority)) {
      res.writeHead(403, { "x-layout-scan-blocked": "1", "content-type": "text/plain" });
      res.end("Blocked by layout-scan --allowed-hosts");
      return;
    }
    const badGateway = (): void => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(502, { "content-length": "0" });
      res.end();
    };
    const headers = stripHopByHop(req.headers);
    headers.host = target.host; // never forward a client-chosen Host for another authority
    const upstream = http.request(
      {
        ...connectOptions(authority.host, authority.port),
        maxHeaderSize: MAX_HEADER_SIZE,
        agent: false, // private connection per request: nothing survives in a shared keep-alive pool
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers,
      },
      (upstreamRes) => {
        // A response cut off by the server must not leave the browser waiting for the rest.
        upstreamRes.on("error", () => res.destroy());
        upstreamRes.on("close", () => {
          if (!upstreamRes.complete) res.destroy();
        });
        try {
          // Throws for a status outside 100-999 or header values Node refuses to send: that fails
          // this one request, never the process (an MCP server keeps running).
          res.writeHead(upstreamRes.statusCode ?? 502, stripHopByHop(upstreamRes.headers));
        } catch {
          upstream.destroy();
          badGateway();
          return;
        }
        upstreamRes.pipe(res);
      },
    );
    // Closed without a response (e.g. an unrequested `101 Switching Protocols`)
    upstream.on("close", badGateway);
    upstream.on("socket", (socket) => track(socket));
    upstream.on("error", () => {
      badGateway();
    });
    // Streaming responses (EventSource, chunked fetch) must end when the browser goes away.
    res.on("close", () => upstream.destroy());
    req.on("close", () => {
      if (!req.complete) upstream.destroy();
    });
    req.pipe(upstream);
  });

  // HTTPS and WebSocket (ws/wss) traffic is tunnelled with CONNECT host:port.
  server.on("connect", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    track(socket);
    const authority = parseAuthority(req.url ?? "", 443);
    if (!allow(authority)) {
      refuse(socket);
      return;
    }
    const upstream = net.connect(connectOptions(authority.host, authority.port), () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    track(upstream);
    bind(socket, upstream);
  });

  // Plain `ws://` through an HTTP proxy may arrive as an absolute-form Upgrade request.
  server.on("upgrade", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    track(socket);
    let target: URL | null = null;
    try {
      target = new URL(req.url ?? "");
    } catch {
      target = null;
    }
    const authority =
      target && (target.protocol === "http:" || target.protocol === "ws:")
        ? parseAuthority(target.host, 80)
        : null;
    if (!target || !allow(authority)) {
      refuse(socket);
      return;
    }
    const requestTarget = `${target.pathname}${target.search}`;
    const hostHeader = target.host;
    const upstream = net.connect(connectOptions(authority.host, authority.port), () => {
      const lines = [`${req.method ?? "GET"} ${requestTarget} HTTP/1.1`, `Host: ${hostHeader}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i] ?? "";
        // Keep Connection/Upgrade (needed for the WebSocket handshake), drop proxy-* and Host.
        if (/^(proxy-|host$|keep-alive$|te$|trailer$|transfer-encoding$)/i.test(name)) continue;
        lines.push(`${name}: ${req.rawHeaders[i + 1] ?? ""}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    track(upstream);
    bind(socket, upstream);
  });

  server.on("connection", (socket) => track(socket));

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("egress proxy failed to bind"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        blocked,
        blockedCount: () => blockedTotal,
        openSockets: () => sockets.size,
        close: () =>
          new Promise<void>((done) => {
            closing = true;
            for (const socket of sockets) socket.destroy();
            sockets.clear();
            server.close(() => done());
          }),
      });
    });
  });
}

/**
 * Chrome switches that route all traffic through the egress proxy and stop the browser itself
 * from resolving names (DNS prefetch) or sending UDP outside the proxy (WebRTC STUN/TURN; QUIC
 * is not used for proxied traffic).
 */
export function egressProxyBrowserArgs(proxyUrl: string): string[] {
  return [
    `--proxy-server=${proxyUrl}`,
    // Chrome bypasses proxies for localhost/loopback by default; route those through it too.
    "--proxy-bypass-list=<-loopback>",
    // Nothing needs local name resolution: the proxy resolves allowed hosts. The EXCLUDE is
    // required: without it Chrome also maps the proxy's own 127.0.0.1 address and every request
    // fails with ERR_PROXY_CONNECTION_FAILED (verified with Chrome 159; see e2e tests).
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    // WebRTC may only use proxied (TCP) connections: no direct UDP to page-chosen IP:port.
    "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  ];
}
