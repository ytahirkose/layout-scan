import type { AuditUrlOptions, AuditUrlResult } from "../types";

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpServerDeps {
  auditUrl?: (options: AuditUrlOptions) => Promise<AuditUrlResult>;
  /**
   * Allow `file://` URLs in the `audit_url` tool. Defaults to `false` (only http/https), or
   * `true` when started with `layout-scan mcp --allow-file-urls` / `LAYOUT_SCAN_MCP_ALLOW_FILE_URLS=1`.
   */
  allowFileUrls?: boolean;
  /**
   * Optional hostname allowlist for `audit_url` (e.g. `['localhost', '127.0.0.1']`). Empty or
   * omitted = any host. Set via `layout-scan mcp --allowed-hosts a,b` / `LAYOUT_SCAN_MCP_ALLOWED_HOSTS`.
   */
  allowedHosts?: string[];
}
