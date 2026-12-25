import { stopAllLiveBrowsers } from "../browser/cleanup";
import { firstLine } from "../text";
import { handleMcpMessage } from "./protocol";
import type { JsonRpcRequest, JsonRpcResponse, McpServerDeps } from "./types";

/** A `tools/call` that is waiting or running. */
interface PendingCall {
  id: string | number;
  isRunning: boolean;
  isCancelled: boolean;
}

/**
 * Starts a newline-delimited JSON-RPC 2.0 MCP server on `inputStream` / `outputStream`.
 * Tool calls run one after another (each may start a browser); everything else is answered at once.
 */
export function startMcpStdioServer(
  inputStream: NodeJS.ReadableStream = process.stdin,
  outputStream: NodeJS.WritableStream = process.stdout,
  deps: McpServerDeps = {},
): Promise<void> {
  let buffer = "";
  let chain = Promise.resolve();
  const pendingCalls = new Set<PendingCall>();
  const pendingAnswers = new Set<Promise<void>>();

  const cancelCall = (requestId: unknown): void => {
    for (const call of pendingCalls) {
      if (call.id !== requestId || call.isCancelled) continue;
      call.isCancelled = true;
      // Calls run one at a time, so the running browser belongs to this one.
      if (call.isRunning) void stopAllLiveBrowsers();
    }
  };

  const processLine = (rawLine: string): void => {
    const line = rawLine.trim();
    if (!line) return;

    let msg: JsonRpcRequest;
    try {
      msg = JSON.parse(line) as JsonRpcRequest;
    } catch {
      const errRes: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      };
      outputStream.write(`${JSON.stringify(errRes)}\n`);
      return;
    }

    if (msg?.method === "notifications/cancelled") {
      cancelCall(msg.params?.requestId);
      return;
    }
    const id = msg?.id;
    if (msg?.method !== "tools/call" || (typeof id !== "string" && typeof id !== "number")) {
      const done = answer(msg).finally(() => pendingAnswers.delete(done));
      pendingAnswers.add(done);
      return;
    }
    const call: PendingCall = { id, isRunning: false, isCancelled: false };
    pendingCalls.add(call);
    chain = chain
      .then(async () => {
        if (call.isCancelled) return;
        call.isRunning = true;
        await answer(msg, call);
      })
      // Never let one failing call poison the chain (which would silently drop all later ones).
      .catch(() => undefined)
      .finally(() => pendingCalls.delete(call));
  };

  const answer = async (msg: JsonRpcRequest, call?: PendingCall): Promise<void> => {
    let response: JsonRpcResponse | null;
    try {
      response = await handleMcpMessage(msg, deps);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const rawId = (msg as { id?: unknown } | null)?.id;
      response = {
        jsonrpc: "2.0",
        id: typeof rawId === "string" || typeof rawId === "number" ? rawId : null,
        error: { code: -32603, message: `Internal error: ${firstLine(message)}` },
      };
    }
    if (response && !call?.isCancelled) {
      outputStream.write(`${JSON.stringify(response)}\n`);
    }
  };

  const MAX_LINE_BYTES = 10 * 1024 * 1024;
  let discardingOversized = false;
  const writeLineTooLarge = () => {
    const errRes: JsonRpcResponse = {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Request exceeds maximum line size (10 MiB)" },
    };
    outputStream.write(`${JSON.stringify(errRes)}\n`);
  };
  inputStream.setEncoding?.("utf8");
  inputStream.on("data", (chunk: string | Buffer) => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    if (discardingOversized) {
      const nl = buffer.indexOf("\n");
      if (nl === -1) {
        buffer = "";
        return;
      }
      buffer = buffer.slice(nl + 1);
      discardingOversized = false;
    }
    if (Buffer.byteLength(buffer, "utf8") > MAX_LINE_BYTES && !buffer.includes("\n")) {
      buffer = "";
      discardingOversized = true;
      writeLineTooLarge();
      return;
    }
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
        writeLineTooLarge();
      } else {
        processLine(line);
      }
      newlineIndex = buffer.indexOf("\n");
    }
  });

  // Resolves once the client closed stdin and every queued request was answered, so the CLI can
  // exit instead of waiting for the event loop to drain (lingering sockets must not keep it alive).
  return new Promise<void>((resolve) => {
    inputStream.on("end", () => {
      if (buffer.trim()) {
        const remaining = buffer;
        buffer = "";
        processLine(remaining);
      }
      void Promise.all([chain, ...pendingAnswers]).then(() => resolve());
    });
  });
}
