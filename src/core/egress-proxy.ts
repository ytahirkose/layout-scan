import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { isHostAllowed, type AllowedHost } from './host-allowlist';

/**
 * Loopback HTTP(S)/WebSocket forward proxy that enforces the `--allowed-hosts` allowlist for the
 * whole headless browser (Node side, zero dependencies). Chrome is launched with
 * `--proxy-server=<this> --proxy-bypass-list=<-loopback>`, so every network request of every
 * target — page, out-of-process iframes, dedicated/shared/service workers, `fetch`, WebSockets —
 * goes through here and is refused unless its host (and port, when the entry has one) is listed.
 */
export interface EgressProxy {
  /** `http://127.0.0.1:<port>` */
  url: string;
  /** `host:port` of every refused request (for diagnostics/tests). */
  blocked: string[];
  close(): Promise<void>;
}

const MAX_BLOCKED_LOG = 200;

function parseAuthority(authority: string, defaultPort: number): { host: string; port: number } | null {
  try {
    const parsed = new URL(`http://${authority}`);
    if (parsed.username || parsed.password) return null;
    return {
      host: parsed.hostname.replace(/^\[|\]$/g, ''),
      port: parsed.port ? Number(parsed.port) : defaultPort,
    };
  } catch {
    return null;
  }
}

function refuse(socket: Duplex): void {
  try {
    socket.end('HTTP/1.1 403 Forbidden\r\nX-Layout-Scan-Blocked: 1\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  } catch {
    socket.destroy();
  }
}

/** Starts the proxy on an ephemeral loopback port. */
export function startEgressProxy(entries: readonly AllowedHost[]): Promise<EgressProxy> {
  const blocked: string[] = [];
  const sockets = new Set<Duplex>();
  const track = (socket: Duplex): void => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  };
  const allow = (target: { host: string; port: number } | null): target is { host: string; port: number } => {
    const ok = Boolean(target) && isHostAllowed(entries, (target as { host: string }).host, (target as { port: number }).port);
    if (!ok && blocked.length < MAX_BLOCKED_LOG) {
      blocked.push(target ? `${target.host}:${target.port}` : '(unparsable)');
    }
    return ok;
  };

  const server = http.createServer((req, res) => {
    // Plain-HTTP proxy requests use the absolute form: GET http://host:port/path HTTP/1.1
    let target: URL;
    try {
      target = new URL(req.url ?? '');
    } catch {
      res.writeHead(400, { 'x-layout-scan-blocked': '1' });
      res.end();
      return;
    }
    const authority = target.protocol === 'http:' ? parseAuthority(target.host, 80) : null;
    if (!allow(authority)) {
      res.writeHead(403, { 'x-layout-scan-blocked': '1', 'content-type': 'text/plain' });
      res.end('Blocked by layout-scan --allowed-hosts');
      return;
    }
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const upstream = http.request(
      {
        host: authority.host,
        port: authority.port,
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });

  // HTTPS and WebSocket (ws/wss) traffic is tunnelled with CONNECT host:port.
  server.on('connect', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    track(socket);
    const authority = parseAuthority(req.url ?? '', 443);
    if (!allow(authority)) {
      refuse(socket);
      return;
    }
    const upstream = net.connect(authority.port, authority.host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    track(upstream);
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
  });

  // Plain `ws://` through an HTTP proxy may arrive as an absolute-form Upgrade request.
  server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    track(socket);
    let target: URL | null = null;
    try {
      target = new URL(req.url ?? '');
    } catch {
      target = null;
    }
    const authority = target && (target.protocol === 'http:' || target.protocol === 'ws:') ? parseAuthority(target.host, 80) : null;
    if (!target || !allow(authority)) {
      refuse(socket);
      return;
    }
    const upstream = net.connect(authority.port, authority.host, () => {
      const lines = [`${req.method ?? 'GET'} ${target.pathname}${target.search} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i] ?? '';
        if (/^proxy-/i.test(name)) continue;
        lines.push(`${name}: ${req.rawHeaders[i + 1] ?? ''}`);
      }
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    track(upstream);
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
  });

  server.on('connection', (socket) => track(socket));

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('egress proxy failed to bind'));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        blocked,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

/**
 * Chrome switches that route all traffic through the egress proxy and stop the browser itself
 * from resolving names (DNS prefetch, WebRTC host candidates) or sending UDP outside the proxy.
 */
export function egressProxyBrowserArgs(proxyUrl: string): string[] {
  return [
    `--proxy-server=${proxyUrl}`,
    // Chrome bypasses proxies for localhost/loopback by default; route those through it too.
    '--proxy-bypass-list=<-loopback>',
    // Nothing needs local name resolution: the proxy is an IP literal and resolves allowed hosts.
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  ];
}
