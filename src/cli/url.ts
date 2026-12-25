import { redactUrlCredentials } from "../core/text-safety";

/** Hint for a scheme-less argument: never guess (a file name must not become a DNS lookup). */
function invalidUrlHint(value: string): string {
  const looksLikeFile =
    /\.(html?|xhtml|json|svg|md|txt)$/i.test(value.split(/[?#]/)[0] ?? "") ||
    value.startsWith(".") ||
    value.startsWith("/");
  const looksLikeHost = /^[a-z\d.-]+(:\d+)?([/?#]|$)/i.test(value) && /[.:]/.test(value);
  const parts = ["layout-scan needs a full URL: http://, https:// or file://."];
  if (looksLikeFile) {
    parts.push(`For a local file use file:///absolute/path/${value.replace(/^[./]+/, "")}.`);
  } else if (looksLikeHost) {
    parts.push(`Did you mean https://${value} (or http://${value} for a local dev server)?`);
  }
  return parts.join(" ");
}

/**
 * Normalizes a user-supplied audit URL: `localhost:3000` / `127.0.0.1:3000` → `http://`; anything
 * else must carry an explicit scheme (no guessing). Only http(s) and file URLs are accepted.
 * @internal
 */
export function normalizeCheckUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const candidate =
    /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed) || trimmed.startsWith("file://")
      ? trimmed
      : /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?([/?#]|$)/i.test(trimmed)
        ? `http://${trimmed}`
        : trimmed;

  let parsed: URL | null = null;
  try {
    parsed = new URL(candidate);
  } catch {
    // Reported below.
  }
  // `my-host:3000` parses as a URL with the scheme "my-host:".
  if (!parsed || /^[a-z\d.-]+:\d+([/?#]|$)/i.test(candidate)) {
    const shown = redactUrlCredentials(trimmed);
    throw new Error(`Invalid URL "${shown}". ${invalidUrlHint(shown)}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && parsed.protocol !== "file:") {
    throw new Error(
      `Unsupported URL protocol "${parsed.protocol}". Use http://, https://, or file://.`,
    );
  }

  return parsed.href;
}
