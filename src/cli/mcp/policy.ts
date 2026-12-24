import { createRequestGuard, isRemoteFileUrl, normalizeHostList } from "../../core/host-allowlist";
import type { LayoutReport } from "../../types";
import { normalizeCheckUrl } from "../url";
import type { McpServerDeps } from "./types";

export function resolveMcpPolicy(
  deps: McpServerDeps,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): { allowFileUrls: boolean; allowedHosts: string[] } {
  const envAllowFile = /^(1|true|yes)$/i.test(env.LAYOUT_SCAN_MCP_ALLOW_FILE_URLS ?? "");
  let hosts = deps.allowedHosts;
  if (hosts === undefined) {
    const rawEnvHosts = env.LAYOUT_SCAN_MCP_ALLOWED_HOSTS ?? "";
    hosts = rawEnvHosts
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    // Like an empty --allowed-hosts value: a variable that is set but lists no host fails closed
    // instead of silently allowing every host. (Unset or empty still means "no allowlist".)
    if (hosts.length === 0 && rawEnvHosts.trim()) {
      throw new Error(
        `LAYOUT_SCAN_MCP_ALLOWED_HOSTS is set (${JSON.stringify(rawEnvHosts)}) but lists no host. Set it to a comma-separated list such as localhost:3000,127.0.0.1:3000, or unset it.`,
      );
    }
  }
  return {
    allowFileUrls: deps.allowFileUrls ?? envAllowFile,
    allowedHosts: normalizeHostList(hosts),
  };
}

const MCP_USAGE =
  "Usage: layout-scan mcp [--allow-file-urls] [--allowed-hosts <host:port|host,...>] (the flag may be repeated; prefer host:port entries).";

/**
 * Parses `layout-scan mcp` options and validates the effective host policy (flags, then the
 * `LAYOUT_SCAN_MCP_*` environment variables). Unknown options are errors: ignoring them would
 * turn a misspelled `--allowed-hosts` into a server without any allowlist.
 * @internal
 */
export function parseMcpArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
):
  | { ok: true; deps: Pick<McpServerDeps, "allowFileUrls" | "allowedHosts">; help?: string }
  | { ok: false; error: string } {
  if (argv.includes("--help") || argv.includes("-h")) {
    return {
      ok: true,
      deps: {},
      help: `${MCP_USAGE}\nStarts the layout-scan MCP server on stdio (JSON-RPC 2.0). Env: LAYOUT_SCAN_MCP_ALLOWED_HOSTS, LAYOUT_SCAN_MCP_ALLOW_FILE_URLS=1. See SECURITY.md.\n`,
    };
  }
  let allowFileUrls = false;
  const hosts: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--allow-file-urls") {
      allowFileUrls = true;
    } else if (arg === "--allowed-hosts" || arg.startsWith("--allowed-hosts=")) {
      const raw = arg.includes("=") ? arg.slice("--allowed-hosts=".length) : argv[++i];
      const entries = (raw ?? "")
        .split(",")
        .map((h) => h.trim())
        .filter(Boolean);
      if (!raw || raw.startsWith("--") || entries.length === 0) {
        return {
          ok: false,
          error: "--allowed-hosts requires a comma-separated list of hostnames.",
        };
      }
      hosts.push(...entries);
    } else {
      return { ok: false, error: `Unknown mcp option: ${JSON.stringify(arg)}. ${MCP_USAGE}` };
    }
  }
  const deps: Pick<McpServerDeps, "allowFileUrls" | "allowedHosts"> = {
    ...(allowFileUrls ? { allowFileUrls: true } : {}),
    ...(hosts.length > 0 ? { allowedHosts: hosts } : {}),
  };
  try {
    resolveMcpPolicy(deps, env);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  return { ok: true, deps };
}

/**
 * Returns an error string when `rawUrl` violates the MCP `audit_url` policy, else `null`.
 * Default: http/https only, any host. `file://` requires `allowFileUrls`.
 */
export function checkMcpUrlPolicy(rawUrl: string, deps: McpServerDeps): string | null {
  let normalized: string;
  try {
    normalized = normalizeCheckUrl(rawUrl);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const parsed = new URL(normalized);
  let policy: ReturnType<typeof resolveMcpPolicy>;
  try {
    policy = resolveMcpPolicy(deps);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  if (parsed.protocol === "file:") {
    if (isRemoteFileUrl(parsed)) return "file:// URLs with a remote host are not supported.";
    return policy.allowFileUrls
      ? null
      : "file:// URLs are disabled for the MCP server. Restart it with `layout-scan mcp --allow-file-urls` (or LAYOUT_SCAN_MCP_ALLOW_FILE_URLS=1) to allow local files.";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return `Unsupported URL protocol "${parsed.protocol}". Use http:// or https://.`;
  }
  if (policy.allowedHosts.length > 0) {
    if (!createRequestGuard(policy.allowedHosts, policy.allowFileUrls)(parsed.href)) {
      return `Host "${parsed.hostname}" is not in the MCP allowlist (${policy.allowedHosts.join(", ")}).`;
    }
  }
  return null;
}

/**
 * Re-checks the URL each report actually ended on (after HTTP / JS redirects) against the host
 * allowlist and `file://` policy, so `--allowed-hosts localhost` cannot be bypassed by a page
 * that redirects elsewhere. Returns an error string for the first violation, else `null`.
 */
export function checkMcpFinalUrls(reports: LayoutReport[], deps: McpServerDeps): string | null {
  const policy = resolveMcpPolicy(deps);
  for (const report of reports) {
    const finalUrl = typeof report.url === "string" ? report.url : "";
    if (!finalUrl || finalUrl === "about:blank") continue;
    let parsed: URL;
    try {
      parsed = new URL(finalUrl);
    } catch {
      continue;
    }
    if (parsed.protocol === "file:" && !policy.allowFileUrls) {
      return `the page navigated to a file:// URL (${finalUrl}), which the MCP policy forbids.`;
    }
    if (
      policy.allowedHosts.length > 0 &&
      (parsed.protocol === "http:" || parsed.protocol === "https:")
    ) {
      if (!createRequestGuard(policy.allowedHosts, policy.allowFileUrls)(parsed.href)) {
        return `the page redirected to host "${parsed.hostname}", which is not in the MCP allowlist (${policy.allowedHosts.join(", ")}); the report was discarded.`;
      }
    }
  }
  return null;
}
