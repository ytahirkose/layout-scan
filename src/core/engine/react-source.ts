import type { ReactSourceInfo } from "../../types";

const REACT_INTERNAL_FRAME_RE =
  /node_modules[/\\](?:react|react-dom|scheduler)|react[_-]jsx-dev-runtime|react\.development|react-dom\.development|\b(?:jsxDEV|jsxWithValidation|jsxWithValidationStatic|jsxWithValidationDynamic|createElementWithValidation|react-stack-top-frame)\b/i;

interface DebugSourceLike {
  fileName?: string;
  lineNumber?: number;
  columnNumber?: number;
}

interface DebugStackLike {
  stack?: string;
}

interface FiberComponentTypeLike {
  displayName?: string;
  name?: string;
  render?: FiberComponentTypeLike;
  type?: FiberComponentTypeLike;
}

interface FiberNodeLike {
  type?: string | FiberComponentTypeLike | ((...args: unknown[]) => unknown) | null;
  return?: FiberNodeLike | null;
  _debugSource?: DebugSourceLike;
  _debugStack?: DebugStackLike | Error | string | null;
  _debugOwner?: FiberNodeLike | null;
}

function resolveFiberComponentName(type: FiberNodeLike["type"]): string | undefined {
  if (!type || typeof type === "string") return undefined;
  if (typeof type === "function") {
    const fn = type as { displayName?: string; name?: string };
    return fn.displayName || fn.name || undefined;
  }
  if (typeof type === "object") {
    return (
      type.displayName ||
      type.name ||
      type.render?.displayName ||
      type.render?.name ||
      type.type?.displayName ||
      type.type?.name ||
      undefined
    );
  }
  return undefined;
}

function parseReactDebugStack(debugStack: FiberNodeLike["_debugStack"]): {
  fnName?: string;
  fileName: string;
  lineNumber: number;
  columnNumber: number;
} | null {
  const stackText =
    typeof debugStack === "string"
      ? debugStack
      : debugStack && typeof debugStack === "object" && typeof debugStack.stack === "string"
        ? debugStack.stack
        : "";
  if (!stackText) return null;

  const lines = stackText.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line === "Error" || line.startsWith("Error:")) continue;
    if (REACT_INTERNAL_FRAME_RE.test(line)) continue;

    let fnName: string | undefined;
    let target = line;

    if (target.startsWith("at ")) {
      target = target.slice(3).trim();
      const openIdx = target.lastIndexOf(" (");
      if (openIdx !== -1 && target.endsWith(")")) {
        fnName = target.slice(0, openIdx).trim() || undefined;
        target = target.slice(openIdx + 2, -1).trim();
      }
    } else {
      const atIdx = target.indexOf("@");
      if (atIdx !== -1) {
        fnName = target.slice(0, atIdx).trim() || undefined;
        target = target.slice(atIdx + 1).trim();
      }
    }

    if (target.length > 2048) continue;
    const lastColon = target.lastIndexOf(":");
    if (lastColon <= 0) continue;
    const secondLastColon = target.lastIndexOf(":", lastColon - 1);
    if (secondLastColon <= 0) continue;
    const colStr = target.slice(lastColon + 1);
    const lineStr = target.slice(secondLastColon + 1, lastColon);
    if (!/^\d+$/.test(lineStr) || !/^\d+$/.test(colStr)) continue;

    const rawFile = target.slice(0, secondLastColon);
    const lineNumber = Number.parseInt(lineStr, 10);
    const columnNumber = Number.parseInt(colStr, 10);
    if (!rawFile || Number.isNaN(lineNumber) || Number.isNaN(columnNumber)) {
      continue;
    }

    let fileName = rawFile.replace(/\?[^/\\]*$/, "");
    if (fileName.startsWith("webpack-internal:///./")) {
      fileName = fileName.slice("webpack-internal:///./".length);
    } else if (fileName.startsWith("webpack-internal:///")) {
      fileName = fileName.slice("webpack-internal:///".length);
    } else if (fileName.startsWith("file:///")) {
      fileName = fileName.slice("file://".length);
    }

    return {
      ...(fnName ? { fnName } : {}),
      fileName,
      lineNumber,
      columnNumber,
    };
  }

  return null;
}

// React fiber data lives on page-controlled DOM objects: any script on the audited page can
// forge it. Never trust its types or contents (newlines would inject lines into agent/CI logs).
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters to remove
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

function sanitizePageText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(UNSAFE_TEXT_RE, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 3)}...` : cleaned;
}

function sanitizePositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10_000_000
    ? Math.floor(value)
    : undefined;
}

function sanitizeReactSource(source: ReactSourceInfo | undefined): ReactSourceInfo | undefined {
  if (!source) return undefined;
  const componentName = sanitizePageText(source.componentName, 120) ?? "UnknownComponent";
  const fileName = sanitizePageText(source.fileName, 512);
  const lineNumber = fileName ? sanitizePositiveInt(source.lineNumber) : undefined;
  const columnNumber = fileName ? sanitizePositiveInt(source.columnNumber) : undefined;
  return {
    componentName,
    ...(fileName ? { fileName } : {}),
    ...(lineNumber !== undefined ? { lineNumber } : {}),
    ...(columnNumber !== undefined ? { columnNumber } : {}),
  };
}

/**
 * Inspects React internal fiber keys (`__reactFiber$` / `__reactInternalInstance$`)
 * on a DOM node to extract the nearest component name and source location.
 * Parses React 19 `_debugStack?.stack` first, falling back cleanly to React 18 `_debugSource`.
 */
export function extractReactSource(el: Element | null | undefined): ReactSourceInfo | undefined {
  try {
    return sanitizeReactSource(extractReactSourceRaw(el));
  } catch {
    // Hostile getters / proxies on fiber objects must never break a scan.
    return undefined;
  }
}

function extractReactSourceRaw(el: Element | null | undefined): ReactSourceInfo | undefined {
  if (!el || typeof el !== "object") return undefined;

  const fiberKey = Object.keys(el).find(
    (key) => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$"),
  );
  if (!fiberKey) return undefined;

  const hostFiber = (el as unknown as Record<string, unknown>)[fiberKey] as
    | FiberNodeLike
    | undefined;
  if (!hostFiber || typeof hostFiber !== "object") return undefined;

  let cursor: FiberNodeLike | null | undefined = hostFiber;
  let componentFiber: FiberNodeLike | null = null;
  let componentName: string | undefined;
  let guard = 0;

  while (cursor && guard < 40) {
    const resolvedName = resolveFiberComponentName(cursor.type);
    if (resolvedName) {
      componentFiber = cursor;
      componentName = resolvedName;
      break;
    }
    cursor = cursor.return;
    guard++;
  }

  // React 19: parse `_debugStack?.stack` FIRST (hostFiber holds the JSX creation site stack).
  const stackLocation =
    parseReactDebugStack(hostFiber._debugStack) ??
    parseReactDebugStack(componentFiber?._debugStack) ??
    parseReactDebugStack(componentFiber?._debugOwner?._debugStack) ??
    parseReactDebugStack(hostFiber._debugOwner?._debugStack);

  // React 18 fallback: `_debugSource`
  const legacySource =
    componentFiber?._debugSource ??
    componentFiber?._debugOwner?._debugSource ??
    hostFiber._debugSource ??
    hostFiber._debugOwner?._debugSource;

  const resolvedComponentName = componentName || stackLocation?.fnName;

  if (stackLocation) {
    return {
      componentName: resolvedComponentName || "UnknownComponent",
      fileName: stackLocation.fileName,
      lineNumber: stackLocation.lineNumber,
      columnNumber: stackLocation.columnNumber,
    };
  }

  if (!resolvedComponentName) {
    if (!legacySource?.fileName) return undefined;
    return {
      componentName: "UnknownComponent",
      fileName: legacySource.fileName,
      lineNumber: legacySource.lineNumber,
      columnNumber: legacySource.columnNumber,
    };
  }

  return {
    componentName: resolvedComponentName,
    ...(legacySource?.fileName ? { fileName: legacySource.fileName } : {}),
    ...(typeof legacySource?.lineNumber === "number"
      ? { lineNumber: legacySource.lineNumber }
      : {}),
    ...(typeof legacySource?.columnNumber === "number"
      ? { columnNumber: legacySource.columnNumber }
      : {}),
  };
}
