export function hasNativeWebSocket(): boolean {
  return typeof (globalThis as { WebSocket?: unknown }).WebSocket === "function";
}

export function missingWebSocketMessage(): string {
  const nodeVersion = typeof process !== "undefined" ? process.versions?.node : "unknown";
  return `The zero-dependency Chrome/Edge fallback needs a built-in WebSocket (Node >= 22; Node 21 with --experimental-websocket), but this is Node ${nodeVersion}. Either upgrade Node or install Playwright: \`npm i -D playwright && npx playwright install chromium\`.`;
}

interface CdpTargetInfo {
  id: string;
  webSocketDebuggerUrl: string;
}

export async function createCdpTarget(port: number, timeoutMs = 10_000): Promise<CdpTargetInfo> {
  const endpoint = `http://127.0.0.1:${port}/json/new?about:blank`;
  let res = await fetch(endpoint, { method: "PUT", signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    res = await fetch(endpoint, { method: "GET", signal: AbortSignal.timeout(timeoutMs) });
  }
  if (!res.ok) {
    throw new Error(`Failed to open CDP page target (HTTP ${res.status}).`);
  }
  const json = (await res.json()) as Partial<CdpTargetInfo>;
  if (!json.id || !json.webSocketDebuggerUrl) {
    throw new Error("CDP target response did not include webSocketDebuggerUrl.");
  }
  let parsedWs: URL;
  try {
    parsedWs = new URL(json.webSocketDebuggerUrl);
  } catch {
    throw new Error("CDP target returned an invalid webSocketDebuggerUrl.");
  }
  if (
    parsedWs.protocol !== "ws:" ||
    (parsedWs.hostname !== "127.0.0.1" && parsedWs.hostname !== "localhost") ||
    parsedWs.port !== String(port)
  ) {
    throw new Error(
      `CDP target returned an unexpected WebSocket endpoint (${json.webSocketDebuggerUrl}).`,
    );
  }
  return { id: json.id, webSocketDebuggerUrl: json.webSocketDebuggerUrl };
}

export class SimpleCdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  private readonly eventListeners = new Map<string, Set<(params: unknown) => void>>();
  private readonly eventCancelers = new Set<() => void>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as {
          id?: number;
          method?: string;
          params?: unknown;
          result?: unknown;
          error?: { message?: string };
        };
        if (typeof msg.id === "number") {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) {
              entry.reject(new Error(msg.error.message || "CDP command error"));
            } else {
              entry.resolve(msg.result);
            }
          }
        } else if (msg.method) {
          const listeners = this.eventListeners.get(msg.method);
          if (listeners) {
            for (const fn of [...listeners]) fn(msg.params);
          }
        }
      } catch {
        // Ignore malformed frame
      }
    });
    ws.addEventListener("close", () => {
      this.cleanupPending("CDP connection closed");
    });
  }

  private cleanupPending(reason: string): void {
    this.closed = true;
    for (const [, entry] of this.pending) {
      entry.reject(new Error(reason));
    }
    this.pending.clear();
    for (const cancel of [...this.eventCancelers]) {
      cancel();
    }
    this.eventCancelers.clear();
  }

  static connect(wsUrl: string): Promise<SimpleCdpClient> {
    const WsCtor = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (typeof WsCtor !== "function") {
      return Promise.reject(new Error(missingWebSocketMessage()));
    }

    return new Promise((resolve, reject) => {
      const ws = new WsCtor(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error("Timed out connecting to Chrome DevTools WebSocket."));
      }, 10_000);

      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve(new SimpleCdpClient(ws));
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("Failed connecting to Chrome DevTools WebSocket."));
      });
    });
  }

  send<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30_000,
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error("CDP connection closed"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP call timed out: ${method}`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** Subscribes to a CDP event; returns an unsubscribe function. */
  onEvent(method: string, listener: (params: unknown) => void): () => void {
    const set = this.eventListeners.get(method) ?? new Set();
    this.eventListeners.set(method, set);
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  /** Resolves with whether the event arrived before the timeout. */
  waitForEvent(method: string, timeoutMs = 20_000): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    return new Promise((resolve) => {
      let settled = false;
      const set = this.eventListeners.get(method) ?? new Set();
      this.eventListeners.set(method, set);

      const finish = (arrived: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        set.delete(listener);
        this.eventCancelers.delete(cancel);
        resolve(arrived);
      };

      const cancel = () => finish(false);
      const listener = () => finish(true);
      const timer = setTimeout(cancel, timeoutMs);
      this.eventCancelers.add(cancel);
      set.add(listener);
    });
  }

  close(): void {
    this.cleanupPending("CDP connection closed");
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}
