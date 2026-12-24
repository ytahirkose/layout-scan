// @vitest-environment node
import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { blockedRequestLabel, formatBlockedWarning, isBrowserServiceLabel } from "../cli";
import { type EgressProxy, egressProxyBrowserArgs, startEgressProxy } from "../core/egress-proxy";
import { parseAllowedHosts } from "../core/host-allowlist";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function upstreamServer(
  handler: http.RequestListener,
): Promise<{ port: number; server: http.Server }> {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  server.on("upgrade", (_req, sock) =>
    sock.end(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhello",
    ),
  );
  return { port: (server.address() as net.AddressInfo).port, server };
}

async function proxyFor(
  hosts: string[],
  idleTimeoutMs?: number,
): Promise<EgressProxy & { port: number }> {
  const proxy = await startEgressProxy(
    parseAllowedHosts(hosts),
    idleTimeoutMs ? { idleTimeoutMs } : {},
  );
  cleanups.push(() => proxy.close());
  return { ...proxy, port: Number(new URL(proxy.url).port) };
}

/** Sends raw bytes to the proxy and resolves with everything it answered until close or `until`. */
function raw(port: number, payload: string, until?: RegExp, timeoutMs = 3000): Promise<string> {
  return new Promise((resolve) => {
    const sock = net.connect(port, "127.0.0.1", () => sock.write(payload));
    let out = "";
    const done = () => {
      clearTimeout(timer);
      sock.destroy();
      resolve(out);
    };
    const timer = setTimeout(done, timeoutMs);
    sock.on("data", (d) => {
      out += d.toString("latin1");
      if (until?.test(out)) done();
    });
    sock.on("close", done);
    sock.on("error", done);
  });
}

describe("egress proxy", () => {
  it("forwards allowed absolute-form requests with a rewritten Host and no hop-by-hop headers", async () => {
    let seen: http.IncomingHttpHeaders = {};
    const up = await upstreamServer((req, res) => {
      seen = req.headers;
      res.end("ok");
    });
    const proxy = await proxyFor([`127.0.0.1:${up.port}`]);
    const out = await raw(
      proxy.port,
      `GET http://127.0.0.1:${up.port}/x HTTP/1.1\r\nHost: evil.example\r\nConnection: close, x-secret\r\nX-Secret: 1\r\nKeep-Alive: timeout=5\r\nTE: trailers\r\nProxy-Authorization: Basic Zm9v\r\n\r\n`,
      /ok$/,
    );
    expect(out).toMatch(/^HTTP\/1\.1 200/);
    expect(seen.host).toBe(`127.0.0.1:${up.port}`);
    expect(seen["x-secret"]).toBeUndefined();
    expect(seen["keep-alive"]).toBeUndefined();
    expect(seen.te).toBeUndefined();
    expect(seen["proxy-authorization"]).toBeUndefined();
  });

  it("refuses unlisted hosts, other ports, userinfo and origin-form requests", async () => {
    const up = await upstreamServer((_req, res) => res.end("ok"));
    const proxy = await proxyFor([`127.0.0.1:${up.port}`]);
    expect(
      await raw(
        proxy.port,
        `GET http://localhost:${up.port}/ HTTP/1.1\r\nHost: x\r\n\r\n`,
        /\r\n\r\n/,
      ),
    ).toMatch(/^HTTP\/1\.1 403/);
    expect(
      await raw(
        proxy.port,
        `GET http://127.0.0.1:${up.port + 1}/ HTTP/1.1\r\nHost: x\r\n\r\n`,
        /\r\n\r\n/,
      ),
    ).toMatch(/^HTTP\/1\.1 403/);
    expect(
      await raw(proxy.port, `CONNECT evil@127.0.0.1:${up.port} HTTP/1.1\r\n\r\n`, /\r\n\r\n/),
    ).toMatch(/^HTTP\/1\.1 403/);
    expect(await raw(proxy.port, `CONNECT example.com:443 HTTP/1.1\r\n\r\n`, /\r\n\r\n/)).toMatch(
      /^HTTP\/1\.1 403/,
    );
    expect(await raw(proxy.port, `GET / HTTP/1.1\r\nHost: x\r\n\r\n`, /\r\n\r\n/)).toMatch(
      /^HTTP\/1\.1 400/,
    );
    expect(proxy.blockedCount()).toBe(4);
    expect(proxy.blocked).toEqual([
      `localhost:${up.port}`,
      `127.0.0.1:${up.port + 1}`,
      "(unparsable)",
      "example.com:443",
    ]);
  });

  it("tunnels allowed CONNECT and absolute-form WebSocket upgrades", async () => {
    const up = await upstreamServer((_req, res) => res.end("ok"));
    const proxy = await proxyFor([`127.0.0.1:${up.port}`]);
    const tunnel = await raw(
      proxy.port,
      `CONNECT 127.0.0.1:${up.port} HTTP/1.1\r\n\r\nGET /t HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`,
      /ok$/,
    );
    expect(tunnel).toMatch(/^HTTP\/1\.1 200 Connection Established/);
    expect(tunnel).toMatch(/ok$/);
    const ws = await raw(
      proxy.port,
      `GET ws://127.0.0.1:${up.port}/hmr HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
      /hello/,
    );
    expect(ws).toMatch(/101 Switching Protocols/);
  });

  it("maps localhost and *.localhost to loopback on every platform", async () => {
    const up = await upstreamServer((_req, res) => res.end("ok"));
    const proxy = await proxyFor([`app.localhost:${up.port}`]);
    const out = await raw(
      proxy.port,
      `GET http://app.localhost:${up.port}/ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`,
      /ok$/,
    );
    expect(out).toMatch(/^HTTP\/1\.1 200/);
  });

  it("tears down upstream streams when the client goes away, and close() leaves nothing open", async () => {
    let upstreamClosed = 0;
    const up = await upstreamServer((req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: 1\n\n");
      req.on("close", () => upstreamClosed++);
      // never ends: an EventSource / streaming fetch
    });
    const proxy = await proxyFor([`127.0.0.1:${up.port}`]);
    await raw(
      proxy.port,
      `GET http://127.0.0.1:${up.port}/sse HTTP/1.1\r\nHost: x\r\n\r\n`,
      /data: 1/,
    );
    await new Promise((r) => setTimeout(r, 200));
    expect(upstreamClosed).toBe(1);

    // a second stream left open while the proxy closes
    const lingering = net.connect(proxy.port, "127.0.0.1", () =>
      lingering.write(`GET http://127.0.0.1:${up.port}/sse HTTP/1.1\r\nHost: x\r\n\r\n`),
    );
    lingering.on("error", () => undefined);
    await new Promise((r) => setTimeout(r, 300));
    expect(proxy.openSockets()).toBeGreaterThan(0);
    await proxy.close();
    await new Promise((r) => setTimeout(r, 200));
    expect(proxy.openSockets()).toBe(0);
    expect(upstreamClosed).toBe(2);
    const open = await new Promise<number>((r) => up.server.getConnections((_e, n) => r(n)));
    expect(open).toBe(0);
  });

  it("closes idle tunnels after the idle timeout", async () => {
    const up = await upstreamServer((_req, res) => res.end("ok"));
    const proxy = await proxyFor([`127.0.0.1:${up.port}`], 200);
    const t0 = Date.now();
    const out = await raw(
      proxy.port,
      `CONNECT 127.0.0.1:${up.port} HTTP/1.1\r\n\r\n`,
      undefined,
      3000,
    );
    expect(out).toMatch(/200 Connection Established/);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("malformed, cut-off and missing responses fail one request, fast, and never the process", async () => {
    const server = net.createServer((sock) => {
      sock.on("error", () => undefined);
      sock.on("data", (d) => {
        const path = d.toString().split(" ")[1] ?? "";
        if (path === "/s000") sock.end("HTTP/1.1 000 X\r\nContent-Length: 0\r\n\r\n");
        else if (path === "/s099") sock.end("HTTP/1.1 099 Odd\r\nContent-Length: 0\r\n\r\n");
        else if (path === "/cut") sock.end("HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\nabc");
        else if (path === "/s101")
          sock.write("HTTP/1.1 101 Switching\r\nUpgrade: x\r\nConnection: upgrade\r\n\r\n");
        else if (path === "/none") sock.end();
        else if (path === "/big")
          sock.end(`HTTP/1.1 200 OK\r\nX-Big: ${"a".repeat(20_000)}\r\nContent-Length: 0\r\n\r\n`);
        else sock.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const port = (server.address() as net.AddressInfo).port;
    const proxy = await proxyFor([`127.0.0.1:${port}`]);
    const get = async (path: string) => {
      const t0 = Date.now();
      // keep-alive on purpose: only the proxy may end a cut-off response
      const out = await new Promise<string>((resolve) => {
        const req = http.get(
          {
            host: "127.0.0.1",
            port: proxy.port,
            path: `http://127.0.0.1:${port}${path}`,
            agent: false,
            maxHeaderSize: 64_000,
          },
          (res) => {
            res.on("error", () => resolve(`${res.statusCode} cut`));
            res.on("end", () => resolve(`${res.statusCode}`));
            res.resume();
          },
        );
        req.on("error", () => resolve("error"));
      });
      expect(Date.now() - t0).toBeLessThan(3000);
      return out;
    };
    expect(await get("/s000")).toBe("502");
    expect(await get("/s099")).toBe("502");
    expect(await get("/s101")).toBe("502");
    expect(await get("/none")).toBe("502");
    expect(await get("/cut")).toBe("200 cut");
    expect(await get("/big")).toBe("200");
    expect(await get("/ok")).toBe("200");
  });

  it("tells Chrome's own background hosts from the page's", () => {
    for (const l of [
      "clients2.google.com:443",
      "clients2.google.com:80",
      "accounts.google.com:443",
      "update.googleapis.com:443",
      "www.gstatic.com:443",
      "www.google.com:443",
    ]) {
      expect(isBrowserServiceLabel(l), l).toBe(true);
    }
    for (const l of [
      "fonts.googleapis.com:443",
      "fonts.gstatic.com:443",
      "www.google.com:8080",
      "clients2.google.com.evil.test:443",
      "maps.googleapis.com:443",
    ]) {
      expect(isBrowserServiceLabel(l), l).toBe(false);
    }
  });

  it("launches Chrome with the switches that actually exist", () => {
    const args = egressProxyBrowserArgs("http://127.0.0.1:1");
    expect(args).toContain("--webrtc-ip-handling-policy=disable_non_proxied_udp");
    expect(args).toContain("--proxy-bypass-list=<-loopback>");
    expect(args).toContain("--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1");
    expect(args.some((a) => a.startsWith("--force-webrtc"))).toBe(false);
  });

  it("summarizes refused requests without paths or control characters", () => {
    expect(blockedRequestLabel("https://fonts.example.com/css?family=x#y")).toBe(
      "fonts.example.com:443",
    );
    expect(blockedRequestLabel("ws://a.test:81/sock")).toBe("a.test:81");
    expect(blockedRequestLabel("file:///etc/passwd")).toBe("file:");
    expect(formatBlockedWarning(0, [])).toBeNull();
    const w = formatBlockedWarning(9, [
      "a:443",
      "a:443",
      "b:80",
      "c:1",
      "d:2",
      "e:3",
      "f\u001b[31m:4",
    ]);
    expect(w).toMatch(
      /^9 request\(s\) to unlisted hosts were refused by --allowed-hosts \(a:443, b:80, c:1, d:2, e:3, \+1 more\)/,
    );
    expect(w?.includes("\u001b")).toBe(false);
  });
});
