import { LAYOUT_SCAN_VERSION } from "../../core/version";
import { callMcpTool } from "./audit-tools";
import { MCP_TOOLS } from "./tools";
import type { JsonRpcRequest, JsonRpcResponse, McpServerDeps } from "./types";

/** Versions that start with an `initialize` handshake. */
const HANDSHAKE_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/** Versions without a handshake: every request names its version and capabilities in `_meta`. */
const STATELESS_VERSIONS = ["2026-07-28"];

const META_PREFIX = "io.modelcontextprotocol/";

const UNSUPPORTED_PROTOCOL_VERSION = -32022;

const SERVER_INFO = { name: "layout-scan", version: LAYOUT_SCAN_VERSION };

const CAPABILITIES = { tools: { listChanged: false } };

/** The tool list and the server's identity only change with a new version of the package. */
const CACHE_HINTS = { ttlMs: 3_600_000, cacheScope: "public" };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a request belongs to a stateless protocol version (2026-07-28 and later). Clients of
 * the handshake versions never send this `_meta` key or call `server/discover`.
 */
function isStatelessRequest(method: string, params: Record<string, unknown>): boolean {
  return (
    method === "server/discover" ||
    (isObject(params._meta) && `${META_PREFIX}protocolVersion` in params._meta)
  );
}

async function handleStatelessRequest(
  id: string | number,
  method: string,
  params: Record<string, unknown>,
  deps: McpServerDeps,
): Promise<JsonRpcResponse> {
  const fail = (code: number, message: string, data?: unknown): JsonRpcResponse => ({
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  });
  const complete = (result: object): JsonRpcResponse => ({
    jsonrpc: "2.0",
    id,
    result: {
      resultType: "complete",
      ...result,
      _meta: { [`${META_PREFIX}serverInfo`]: SERVER_INFO },
    },
  });

  const meta = isObject(params._meta) ? params._meta : {};
  const version = meta[`${META_PREFIX}protocolVersion`];
  if (typeof version !== "string") {
    return fail(-32602, `Invalid params: _meta["${META_PREFIX}protocolVersion"] is required`);
  }
  if (!STATELESS_VERSIONS.includes(version)) {
    return fail(UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {
      supported: STATELESS_VERSIONS,
      requested: version,
    });
  }
  if (!isObject(meta[`${META_PREFIX}clientCapabilities`])) {
    return fail(-32602, `Invalid params: _meta["${META_PREFIX}clientCapabilities"] is required`);
  }

  if (method === "server/discover") {
    return complete({
      supportedVersions: STATELESS_VERSIONS,
      capabilities: CAPABILITIES,
      ...CACHE_HINTS,
    });
  }
  if (method === "tools/list") return complete({ tools: MCP_TOOLS, ...CACHE_HINTS });
  if (method === "tools/call") {
    const toolName = typeof params.name === "string" ? params.name : "";
    const result = await callMcpTool(
      toolName,
      isObject(params.arguments) ? params.arguments : {},
      deps,
    );
    return result ? complete(result) : fail(-32602, `Unknown tool: ${toolName}`);
  }
  return fail(-32601, `Method not found: ${method}`);
}

/**
 * Handles a single JSON-RPC 2.0 MCP message, either from a client that opens with `initialize`
 * (2025-11-25 and earlier) or from one that sends its version with every request (2026-07-28).
 * Returns `null` for notifications (requests without `id`).
 */
export async function handleMcpMessage(
  request: JsonRpcRequest,
  deps: McpServerDeps = {},
): Promise<JsonRpcResponse | null> {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid Request" },
    };
  }

  const id = request.id;
  if (id === undefined || id === null) return null;

  const method = request.method;
  if (typeof method !== "string") {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Invalid Request: method must be a string" },
    };
  }
  const params = isObject(request.params) ? request.params : {};

  if (isStatelessRequest(method, params)) return handleStatelessRequest(id, method, params, deps);

  if (method === "initialize") {
    const requestedVersion =
      typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    // Echo the client's version when we support it; otherwise offer our latest supported version
    // (the client may then disconnect if it cannot speak it), per the MCP lifecycle spec.
    const protocolVersion = HANDSHAKE_VERSIONS.includes(requestedVersion)
      ? requestedVersion
      : (HANDSHAKE_VERSIONS[0] as string);

    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion,
        capabilities: CAPABILITIES,
        serverInfo: SERVER_INFO,
      },
    };
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (method === "tools/call") {
    const toolName = typeof params.name === "string" ? params.name : "";
    const args = isObject(params.arguments) ? params.arguments : {};

    const result = await callMcpTool(toolName, args, deps);
    if (result) return { jsonrpc: "2.0", id, result };

    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32602,
        message: `Unknown tool: ${toolName}`,
      },
    };
  }

  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32601,
      message: `Method not found: ${method}`,
    },
  };
}
