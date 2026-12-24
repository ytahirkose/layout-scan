export const SRCROOT = "%SRCROOT%";

export interface NormalizedArtifact {
  uri: string;
  uriBaseId?: string;
}

function stripLeadingDotSlash(value: string): string {
  let out = value;
  while (out.startsWith("./")) out = out.slice(2);
  return out.replace(/^\/+/, "");
}

function isAbsoluteFsPath(value: string): boolean {
  return value.startsWith("/") || /^[a-zA-Z]:\//.test(value);
}

export function encodeUriPath(value: string): string {
  return value
    .split("/")
    .map((segment) => (/^[a-zA-Z]:$/.test(segment) ? segment : encodeURIComponent(segment)))
    .join("/");
}

export function normalizeRoot(srcRoot: string | undefined): string | undefined {
  if (!srcRoot) return undefined;
  const root = srcRoot.replace(/\\/g, "/");
  let end = root.length;
  while (end > 0 && root[end - 1] === "/") end--;
  return root.slice(0, end) || undefined;
}

/**
 * Normalizes React debug file names (absolute paths, `webpack://`, `webpack-internal:///`,
 * Vite dev-server URLs incl. `/@fs/`, Turbopack `[project]/`, `file://`) into a repository-relative
 * URI with `uriBaseId: '%SRCROOT%'` whenever possible.
 */
export function normalizeSourceArtifact(rawFileName: string, srcRoot?: string): NormalizedArtifact {
  if (typeof rawFileName !== "string") {
    return { uri: "" };
  }
  let value = rawFileName.trim().replace(/\\/g, "/");
  value = value.replace(/[?#].*$/, "");

  if (/^webpack-internal:\/\/\//.test(value)) {
    value = value.replace(/^webpack-internal:\/\/\//, "");
    value = value.replace(/^\([^)]*\)\//, "");
  } else if (/^webpack:\/\//.test(value)) {
    // webpack://<namespace>/./src/App.tsx
    value = value.replace(/^webpack:\/\/[^/]*\//, "");
  } else if (/^file:\/\//i.test(value)) {
    try {
      value = decodeURIComponent(new URL(value).pathname);
      if (/^\/[a-zA-Z]:\//.test(value)) value = value.slice(1);
    } catch {
      value = value.replace(/^file:\/\//i, "");
    }
  } else if (/^https?:\/\//i.test(value)) {
    // Dev-server URL (Vite / Next / CRA): the pathname mirrors the project root.
    try {
      value = decodeURIComponent(new URL(value).pathname);
    } catch {
      value = value.replace(/^https?:\/\/[^/]*/i, "");
    }
    if (value.startsWith("/@fs/")) {
      value = value.slice("/@fs".length);
      if (/^\/[a-zA-Z]:\//.test(value)) value = value.slice(1);
    } else {
      value = stripLeadingDotSlash(value);
    }
  }

  value = value.replace(/^\[project\]\//, "");

  const root = normalizeRoot(srcRoot);
  if (isAbsoluteFsPath(value)) {
    if (root) {
      const lowerValue = /^[a-zA-Z]:\//.test(value) ? value.toLowerCase() : value;
      const lowerRoot = /^[a-zA-Z]:\//.test(root) ? root.toLowerCase() : root;
      if (lowerValue.startsWith(`${lowerRoot}/`)) {
        const rel = value.slice(root.length + 1);
        const relSegments = rel.split("/");
        const hasTraversal = relSegments.includes("..");
        if (!hasTraversal) {
          return { uri: encodeUriPath(rel), uriBaseId: SRCROOT };
        }
      }
    }
    const absolute = value.startsWith("/") ? value : `/${value}`;
    return { uri: `file://${encodeUriPath(absolute)}` };
  }

  const relative = stripLeadingDotSlash(value);
  if (!relative) {
    return { uri: rawFileName };
  }
  if (relative.split("/").includes("..")) {
    return { uri: encodeUriPath(relative) };
  }
  return { uri: encodeUriPath(relative), uriBaseId: SRCROOT };
}
