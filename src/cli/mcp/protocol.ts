import { LAYOUT_SCAN_VERSION } from "../../core/version";
import { callMcpTool } from "./audit-tools";
import { MCP_TOOLS } from "./tools";
import type { JsonRpcRequest, JsonRpcResponse, McpServerDeps } from "./types";

const SUPPORTED_MCP_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/**
 * Handles a single JSON-RPC 2.0 MCP message (`initialize`, `tools/list`, `tools/call`, `ping`).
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

  const hasId = request.id !== undefined && request.id !== null;
  if (!hasId) {
    return null;
  }

  const id = request.id ?? null;
  const method = request.method;
  if (typeof method !== "string") {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Invalid Request: method must be a string" },
    };
  }
  const params =
    request.params && typeof request.params === "object" && !Array.isArray(request.params)
      ? request.params
      : {};

  if (method === "initialize") {
    const requestedVersion =
      typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    // Echo the client's version when we support it; otherwise offer our latest supported version
    // (the client may then disconnect if it cannot speak it), per the MCP lifecycle spec.
    const protocolVersion = SUPPORTED_MCP_VERSIONS.includes(requestedVersion)
      ? requestedVersion
      : (SUPPORTED_MCP_VERSIONS[0] as string);

    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: "layout-scan",
          version: LAYOUT_SCAN_VERSION,
        },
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
    const args =
      params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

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
