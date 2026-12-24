import { collectBaselineKnownFindings, isKnownBaselineFinding } from './baseline';
import type { LayoutReportSetDiff } from './diff';
import { safeReactSource } from './text-safety';
import { LAYOUT_SCAN_VERSION } from './version';
import type {
  ClsIssue,
  ContrastIssue,
  LayoutReport,
  OverflowIssue,
  ReactSourceInfo,
  StackingIssue,
  StickyIssue,
  TouchTargetIssue,
} from '../types';

export type SarifRuleId =
  | 'layout-scan/overflow'
  | 'layout-scan/broken-sticky'
  | 'layout-scan/trapped-z-index'
  | 'layout-scan/cls'
  | 'layout-scan/touch-target'
  | 'layout-scan/contrast';

export type SarifLevel = 'error' | 'warning' | 'note';

export interface SarifMessage {
  text: string;
}

export interface SarifRule {
  id: SarifRuleId;
  name: string;
  shortDescription: SarifMessage;
  fullDescription: SarifMessage;
  helpUri: string;
  defaultConfiguration: {
    level: SarifLevel;
  };
}

export interface SarifLocation {
  physicalLocation: {
    artifactLocation: {
      uri: string;
      /** `%SRCROOT%` when `uri` is a repository-relative source path. */
      uriBaseId?: string;
    };
    region?: {
      startLine: number;
      startColumn?: number;
    };
  };
  logicalLocations?: Array<{
    name: string;
    kind: string;
    fullyQualifiedName?: string;
  }>;
}

export interface SarifResult {
  ruleId: SarifRuleId;
  level: SarifLevel;
  message: SarifMessage;
  locations: SarifLocation[];
  /** Stable per-issue fingerprint so GitHub Code Scanning tracks alerts across runs. */
  partialFingerprints?: Record<string, string>;
  /**
   * SARIF 2.1.0 `baselineState`, set only when `FormatSarifOptions.baseline` is given:
   * `'new'` for findings absent from the baseline, `'unchanged'` for known ones.
   */
  baselineState?: 'new' | 'unchanged';
  properties: Record<string, unknown>;
}

export interface SarifRun {
  tool: {
    driver: {
      name: string;
      version: string;
      informationUri: string;
      rules: SarifRule[];
    };
  };
  /** Present when results use `uriBaseId: '%SRCROOT%'`. */
  originalUriBaseIds?: Record<string, { uri?: string; description?: SarifMessage }>;
  results: SarifResult[];
}

/**
 * SARIF 2.1.0 log object compatible with GitHub Code Scanning (`github/codeql-action/upload-sarif`).
 */
export interface SarifLog {
  $schema: string;
  version: '2.1.0';
  runs: SarifRun[];
}

export interface FormatSarifOptions {
  toolVersion?: string;
  /**
   * Absolute repository root (e.g. `process.cwd()`). Absolute React source paths under this
   * directory are emitted as repo-relative URIs with `uriBaseId: '%SRCROOT%'`.
   */
  srcRoot?: string;
  /**
   * Repository-relative file used as the location for findings without React source info
   * (e.g. `'src/app/page.tsx'`). Defaults to the audited page URL.
   */
  fallbackArtifactUri?: string;
  /**
   * Merge identical findings reported at several viewports into one result
   * (`properties.viewports` lists all of them). Defaults to `true`.
   */
  dedupeAcrossViewports?: boolean;
  /**
   * Baseline diff (e.g. `compareWithBaseline(...).setDiff`). When set, every result carries a
   * SARIF `baselineState` (`'new'` | `'unchanged'`). Since `1.6.0`.
   */
  baseline?: LayoutReportSetDiff;
}

const SARIF_SCHEMA_URL =
  'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json';
const TOOL_INFO_URI = 'https://github.com/ytahirkose/layout-scan';

const SARIF_RULES: SarifRule[] = [
  {
    id: 'layout-scan/overflow',
    name: 'HorizontalOverflow',
    shortDescription: {
      text: 'Element causes horizontal viewport overflow.',
    },
    fullDescription: {
      text: 'An element extends beyond the layout viewport horizontal bounds without an overflow-x clipping ancestor.',
    },
    helpUri: TOOL_INFO_URI,
    defaultConfiguration: { level: 'error' },
  },
  {
    id: 'layout-scan/broken-sticky',
    name: 'BrokenStickyPosition',
    shortDescription: {
      text: 'position: sticky element cannot stick.',
    },
    fullDescription: {
      text: 'A position: sticky element is blocked by an ancestor overflow container, missing inset offset, or zero scroll room.',
    },
    helpUri: TOOL_INFO_URI,
    defaultConfiguration: { level: 'warning' },
  },
  {
    id: 'layout-scan/trapped-z-index',
    name: 'TrappedZIndex',
    shortDescription: {
      text: 'High z-index or fixed element is trapped inside an ancestor stacking context.',
    },
    fullDescription: {
      text: 'An element with a high z-index or position: fixed is scoped by an unexpected ancestor CSS stacking context.',
    },
    helpUri: TOOL_INFO_URI,
    defaultConfiguration: { level: 'error' },
  },
  {
    id: 'layout-scan/cls',
    name: 'CumulativeLayoutShift',
    shortDescription: {
      text: 'Unexpected layout shift contributed to Cumulative Layout Shift (CLS).',
    },
    fullDescription: {
      text: 'A DOM element shifted unexpectedly without recent user input, degrading Core Web Vitals CLS.',
    },
    helpUri: TOOL_INFO_URI,
    defaultConfiguration: { level: 'warning' },
  },
  {
    id: 'layout-scan/touch-target',
    name: 'UndersizedTouchTarget',
    shortDescription: {
      text: 'Interactive element touch target is below the minimum recommended size.',
    },
    fullDescription: {
      text: 'An interactive control is smaller than the minimum touch target size (WCAG 2.2 SC 2.5.8 requires 24px minimum; mobile/tablet default recommends 44px).',
    },
    helpUri: TOOL_INFO_URI,
    defaultConfiguration: { level: 'warning' },
  },
  {
    id: 'layout-scan/contrast',
    name: 'LowColorContrast',
    shortDescription: {
      text: 'Text color contrast fails WCAG 2.1/2.2 AA minimum ratio.',
    },
    fullDescription: {
      text: 'Text foreground color composited against its ancestor background colors does not meet WCAG AA 4.5:1 (normal text) or 3:1 (large text).',
    },
    helpUri: TOOL_INFO_URI,
    defaultConfiguration: { level: 'warning' },
  },
];

const SRCROOT = '%SRCROOT%';
const FINGERPRINT_KEY = 'layoutScanIssue/v1';

interface NormalizedArtifact {
  uri: string;
  uriBaseId?: string;
}

function stripLeadingDotSlash(value: string): string {
  let out = value;
  while (out.startsWith('./')) out = out.slice(2);
  return out.replace(/^\/+/, '');
}

function isAbsoluteFsPath(value: string): boolean {
  return value.startsWith('/') || /^[a-zA-Z]:\//.test(value);
}

function encodeUriPath(value: string): string {
  return value
    .split('/')
    .map((segment) => (/^[a-zA-Z]:$/.test(segment) ? segment : encodeURIComponent(segment)))
    .join('/');
}

function normalizeRoot(srcRoot: string | undefined): string | undefined {
  if (!srcRoot) return undefined;
  const root = srcRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  return root || undefined;
}

/**
 * Normalizes React debug file names (absolute paths, `webpack://`, `webpack-internal:///`,
 * Vite dev-server URLs incl. `/@fs/`, Turbopack `[project]/`, `file://`) into a repository-relative
 * URI with `uriBaseId: '%SRCROOT%'` whenever possible.
 */
export function normalizeSourceArtifact(rawFileName: string, srcRoot?: string): NormalizedArtifact {
  if (typeof rawFileName !== 'string') {
    return { uri: '' };
  }
  let value = rawFileName.trim().replace(/\\/g, '/');
  value = value.replace(/[?#].*$/, '');

  if (/^webpack-internal:\/\/\//.test(value)) {
    value = value.replace(/^webpack-internal:\/\/\//, '');
    value = value.replace(/^\([^)]*\)\//, '');
  } else if (/^webpack:\/\//.test(value)) {
    // webpack://<namespace>/./src/App.tsx
    value = value.replace(/^webpack:\/\/[^/]*\//, '');
  } else if (/^file:\/\//i.test(value)) {
    try {
      value = decodeURIComponent(new URL(value).pathname);
      if (/^\/[a-zA-Z]:\//.test(value)) value = value.slice(1);
    } catch {
      value = value.replace(/^file:\/\//i, '');
    }
  } else if (/^https?:\/\//i.test(value)) {
    // Dev-server URL (Vite / Next / CRA): the pathname mirrors the project root.
    try {
      value = decodeURIComponent(new URL(value).pathname);
    } catch {
      value = value.replace(/^https?:\/\/[^/]*/i, '');
    }
    if (value.startsWith('/@fs/')) {
      value = value.slice('/@fs'.length);
      if (/^\/[a-zA-Z]:\//.test(value)) value = value.slice(1);
    } else {
      value = stripLeadingDotSlash(value);
    }
  }

  value = value.replace(/^\[project\]\//, '');

  const root = normalizeRoot(srcRoot);
  if (isAbsoluteFsPath(value)) {
    if (root) {
      const lowerValue = /^[a-zA-Z]:\//.test(value) ? value.toLowerCase() : value;
      const lowerRoot = /^[a-zA-Z]:\//.test(root) ? root.toLowerCase() : root;
      if (lowerValue.startsWith(`${lowerRoot}/`)) {
        const rel = value.slice(root.length + 1);
        const relSegments = rel.split('/');
        const hasTraversal = relSegments.includes('..');
        if (!hasTraversal) {
          return { uri: encodeUriPath(rel), uriBaseId: SRCROOT };
        }
      }
    }
    const absolute = value.startsWith('/') ? value : `/${value}`;
    return { uri: `file://${encodeUriPath(absolute)}` };
  }

  const relative = stripLeadingDotSlash(value);
  if (!relative) {
    return { uri: rawFileName };
  }
  if (relative.split('/').includes('..')) {
    return { uri: encodeUriPath(relative) };
  }
  return { uri: encodeUriPath(relative), uriBaseId: SRCROOT };
}

/**
 * Removes positional `:nth-of-type(N)` / `:nth-child(N)` segments so fingerprints survive
 * unrelated sibling insertions.
 */
export function normalizeSelectorForFingerprint(selector: string | undefined): string {
  if (!selector) return '';
  return selector.replace(/:nth-(?:of-type|child)\(\d+\)/g, '').trim();
}

/** Small dependency-free 64-bit (2x FNV-1a 32) hex hash, safe in browsers and Node. */
export function hashFingerprint(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

interface LocationContext {
  reportUrl: string;
  selector: string;
  srcRoot?: string;
  fallbackArtifactUri?: string;
}

function buildLocation(
  context: LocationContext,
  rawReactSource?: ReactSourceInfo,
): SarifLocation {
  // Report JSON may come from an untrusted page or a hand-edited baseline file.
  const reactSource = safeReactSource(rawReactSource);
  let artifact: NormalizedArtifact;
  if (reactSource?.fileName) {
    artifact = normalizeSourceArtifact(reactSource.fileName, context.srcRoot);
  } else if (context.fallbackArtifactUri) {
    artifact = normalizeSourceArtifact(context.fallbackArtifactUri, context.srcRoot);
  } else {
    artifact = { uri: context.reportUrl || 'about:blank' };
  }

  const hasValidLine =
    typeof reactSource?.fileName === 'string' &&
    typeof reactSource.lineNumber === 'number' &&
    Number.isFinite(reactSource.lineNumber) &&
    reactSource.lineNumber >= 1;

  const hasValidCol =
    hasValidLine &&
    typeof reactSource?.columnNumber === 'number' &&
    Number.isFinite(reactSource.columnNumber) &&
    reactSource.columnNumber >= 1;

  const location: SarifLocation = {
    physicalLocation: {
      artifactLocation: {
        uri: artifact.uri,
        ...(artifact.uriBaseId ? { uriBaseId: artifact.uriBaseId } : {}),
      },
      ...(hasValidLine
        ? {
            region: {
              startLine: Math.floor(reactSource!.lineNumber!),
              ...(hasValidCol
                ? { startColumn: Math.floor(reactSource!.columnNumber!) }
                : {}),
            },
          }
        : {}),
    },
  };

  const logical: NonNullable<SarifLocation['logicalLocations']> = [];
  if (reactSource?.componentName) {
    logical.push({ name: reactSource.componentName, kind: 'component' });
  }
  if (context.selector) {
    logical.push({
      name: context.selector,
      kind: 'element',
      ...(context.reportUrl ? { fullyQualifiedName: `${context.reportUrl} ${context.selector}` } : {}),
    });
  }
  if (logical.length > 0) {
    location.logicalLocations = logical;
  }

  return location;
}

function baseProperties(
  report: LayoutReport,
  category: string,
  selector: string,
  suggestedFix: string,
  reactSource?: ReactSourceInfo,
): Record<string, unknown> {
  return {
    category,
    selector,
    suggestedFix,
    url: report.url,
    viewport: `${report.viewport.width}x${report.viewport.height}`,
    ...(reactSource?.componentName ? { reactComponent: reactSource.componentName } : {}),
  };
}

function pagePath(url: string): string {
  try {
    return new URL(url).pathname || '/';
  } catch {
    return url;
  }
}

function fingerprintFor(report: LayoutReport, parts: Array<string | undefined>): Record<string, string> {
  const material = [pagePath(report.url), ...parts.map((p) => p ?? '')].join('|');
  return { [FINGERPRINT_KEY]: hashFingerprint(material) };
}

function locationContext(
  report: LayoutReport,
  selector: string,
  options: FormatSarifOptions,
): LocationContext {
  return {
    reportUrl: report.url,
    selector,
    srcRoot: options.srcRoot,
    fallbackArtifactUri: options.fallbackArtifactUri,
  };
}

function mapOverflowResult(
  report: LayoutReport,
  issue: OverflowIssue,
  options: FormatSarifOptions = {},
): SarifResult {
  return {
    ruleId: 'layout-scan/overflow',
    level: 'error',
    message: {
      text: `${issue.message} Suggested fix: ${issue.suggestedFix}`,
    },
    locations: [buildLocation(locationContext(report, issue.selector, options), issue.reactSource)],
    partialFingerprints: fingerprintFor(report, [
      'overflow',
      normalizeSelectorForFingerprint(issue.selector),
      issue.direction,
    ]),
    properties: {
      ...baseProperties(
        report,
        'overflow',
        issue.selector,
        issue.suggestedFix,
        issue.reactSource,
      ),
      overflowPx: issue.overflowPx,
      direction: issue.direction,
      viewportWidth: issue.viewportWidth,
    },
  };
}

function mapStickyResult(
  report: LayoutReport,
  issue: StickyIssue,
  options: FormatSarifOptions = {},
): SarifResult {
  return {
    ruleId: 'layout-scan/broken-sticky',
    level: 'warning',
    message: {
      text: `${issue.message} Suggested fix: ${issue.suggestedFix}`,
    },
    locations: [buildLocation(locationContext(report, issue.selector, options), issue.reactSource)],
    partialFingerprints: fingerprintFor(report, [
      'sticky',
      normalizeSelectorForFingerprint(issue.selector),
      issue.reason,
      normalizeSelectorForFingerprint(issue.blockingSelector),
    ]),
    properties: {
      ...baseProperties(
        report,
        'sticky',
        issue.selector,
        issue.suggestedFix,
        issue.reactSource,
      ),
      reason: issue.reason,
      ...(issue.blockingSelector ? { blockingSelector: issue.blockingSelector } : {}),
      ...(issue.overflowProperty ? { overflowProperty: issue.overflowProperty } : {}),
      ...(issue.overflowValue ? { overflowValue: issue.overflowValue } : {}),
    },
  };
}

function mapStackingResult(
  report: LayoutReport,
  issue: StackingIssue,
  options: FormatSarifOptions = {},
): SarifResult {
  return {
    ruleId: 'layout-scan/trapped-z-index',
    level: issue.severity === 'high' ? 'error' : issue.severity === 'low' ? 'note' : 'warning',
    message: {
      text: `${issue.message} Suggested fix: ${issue.suggestedFix}`,
    },
    locations: [buildLocation(locationContext(report, issue.selector, options), issue.reactSource)],
    partialFingerprints: fingerprintFor(report, [
      'stacking',
      normalizeSelectorForFingerprint(issue.selector),
      normalizeSelectorForFingerprint(issue.trappedBySelector),
      issue.trappedByProperty,
    ]),
    properties: {
      ...baseProperties(
        report,
        'stacking',
        issue.selector,
        issue.suggestedFix,
        issue.reactSource,
      ),
      zIndex: issue.zIndex,
      severity: issue.severity ?? 'medium',
      trappedBySelector: issue.trappedBySelector,
      trappedByProperty: issue.trappedByProperty,
      trappedByValue: issue.trappedByValue,
      ...(issue.competitorSelector ? { competitorSelector: issue.competitorSelector } : {}),
    },
  };
}

function mapClsResult(
  report: LayoutReport,
  issue: ClsIssue,
  options: FormatSarifOptions = {},
): SarifResult {
  const primarySource = issue.sources[0];
  const selector = primarySource?.selector ?? 'document';
  const reactSource = primarySource?.reactSource;
  return {
    ruleId: 'layout-scan/cls',
    level: issue.value >= 0.1 ? 'error' : 'warning',
    message: {
      text: `${issue.message} Suggested fix: ${issue.suggestedFix}`,
    },
    locations: [buildLocation(locationContext(report, selector, options), reactSource)],
    partialFingerprints: fingerprintFor(report, [
      'cls',
      normalizeSelectorForFingerprint(selector),
    ]),
    properties: {
      ...baseProperties(report, 'cls', selector, issue.suggestedFix, reactSource),
      clsValue: issue.value,
      startTime: issue.startTime,
      ...(primarySource
        ? { dx: primarySource.dx, dy: primarySource.dy }
        : {}),
    },
  };
}

function mapTouchTargetResult(
  report: LayoutReport,
  issue: TouchTargetIssue,
  options: FormatSarifOptions = {},
): SarifResult {
  return {
    ruleId: 'layout-scan/touch-target',
    level: issue.severity === 'error' ? 'error' : 'warning',
    message: {
      text: `${issue.message} Suggested fix: ${issue.suggestedFix}`,
    },
    locations: [buildLocation(locationContext(report, issue.selector, options), issue.reactSource)],
    partialFingerprints: fingerprintFor(report, [
      'touch-target',
      normalizeSelectorForFingerprint(issue.selector),
      issue.severity,
    ]),
    properties: {
      ...baseProperties(
        report,
        'touch-target',
        issue.selector,
        issue.suggestedFix,
        issue.reactSource,
      ),
      width: issue.width,
      height: issue.height,
      minRequired: issue.minRequired,
      severity: issue.severity,
      ...(issue.crowded
        ? {
            crowded: true,
            nearestNeighborSelector: issue.nearestNeighborSelector,
            nearestNeighborGapPx: issue.nearestNeighborGapPx,
          }
        : {}),
    },
  };
}

function mapContrastResult(
  report: LayoutReport,
  issue: ContrastIssue,
  options: FormatSarifOptions = {},
): SarifResult {
  return {
    ruleId: 'layout-scan/contrast',
    level: issue.contrastRatio < 3 ? 'error' : 'warning',
    message: {
      text: `${issue.message} Suggested fix: ${issue.suggestedFix}`,
    },
    locations: [buildLocation(locationContext(report, issue.selector, options), issue.reactSource)],
    partialFingerprints: fingerprintFor(report, [
      'contrast',
      normalizeSelectorForFingerprint(issue.selector),
      issue.foregroundColor,
      issue.backgroundColor,
    ]),
    properties: {
      ...baseProperties(
        report,
        'contrast',
        issue.selector,
        issue.suggestedFix,
        issue.reactSource,
      ),
      foregroundColor: issue.foregroundColor,
      backgroundColor: issue.backgroundColor,
      contrastRatio: issue.contrastRatio,
      requiredRatio: issue.requiredRatio,
      fontSizePx: issue.fontSizePx,
      isLargeText: issue.isLargeText,
      suggestedColor: issue.suggestedColor,
    },
  };
}

const LEVEL_RANK: Record<SarifLevel, number> = { note: 0, warning: 1, error: 2 };

function dedupeKey(result: SarifResult): string {
  const loc = result.locations[0]?.physicalLocation;
  const region = loc?.region ? `${loc.region.startLine}:${loc.region.startColumn ?? ''}` : '';
  return [
    result.ruleId,
    result.partialFingerprints?.[FINGERPRINT_KEY] ?? result.message.text,
    loc?.artifactLocation.uri ?? '',
    region,
  ].join('|');
}

/**
 * Merges results that describe the same finding at different viewports into one result,
 * listing every viewport in `properties.viewports` and keeping the most severe level.
 */
function dedupeResults(results: SarifResult[]): SarifResult[] {
  // The fingerprint ignores `:nth-of-type()`, so siblings share a key. Within one viewport they are
  // separate findings; across viewports the same selector is merged first, then the rest in order.
  const selectorOf = (r: SarifResult): string => String(r.properties.selector ?? '');
  const viewportOf = (r: SarifResult): string => String(r.properties.viewport ?? '');
  const groups = new Map<string, SarifResult[]>();
  const selectors = new Set<string>(); // selectors reported per key and viewport
  for (const result of results) {
    selectors.add(JSON.stringify([dedupeKey(result), viewportOf(result), selectorOf(result)]));
  }
  const ordered: SarifResult[] = [];
  for (const result of results) {
    const viewport = viewportOf(result);
    const key = dedupeKey(result);
    const group = groups.get(key) ?? [];
    groups.set(key, group);
    const existing =
      group.find((r) => selectorOf(r) === selectorOf(result)) ??
      group.find(
        (r) =>
          !(r.properties.viewports as string[]).includes(viewport) &&
          !selectors.has(JSON.stringify([key, viewport, selectorOf(r)])),
      );
    if (!existing) {
      const copy: SarifResult = {
        ...result,
        properties: { ...result.properties, viewports: viewport ? [viewport] : [] },
      };
      group.push(copy);
      ordered.push(copy);
      continue;
    }
    const viewports = existing.properties.viewports as string[];
    if (viewport && !viewports.includes(viewport)) viewports.push(viewport);
    if (LEVEL_RANK[result.level] > LEVEL_RANK[existing.level]) existing.level = result.level;
    if (result.baselineState === 'new') existing.baselineState = 'new';
    if (
      typeof result.properties.clsValue === 'number' &&
      typeof existing.properties.clsValue === 'number' &&
      result.properties.clsValue > existing.properties.clsValue
    ) {
      existing.properties.clsValue = result.properties.clsValue;
    }
    if (
      typeof result.properties.overflowPx === 'number' &&
      typeof existing.properties.overflowPx === 'number' &&
      result.properties.overflowPx > existing.properties.overflowPx
    ) {
      existing.properties.overflowPx = result.properties.overflowPx;
    }
  }
  return ordered;
}

/**
 * Exports one or more `LayoutReport` instances as a SARIF 2.1.0 log suitable for
 * GitHub Code Scanning (`upload-sarif`). React source paths are normalized to repo-relative
 * URIs (`uriBaseId: '%SRCROOT%'`) when possible, every result carries `partialFingerprints`,
 * and identical findings across viewports are merged (`properties.viewports`).
 */
export function formatSarif(
  reports: LayoutReport | LayoutReport[],
  options: FormatSarifOptions = {},
): SarifLog {
  const reportList = Array.isArray(reports) ? reports : [reports];
  const rawResults: SarifResult[] = [];

  const knownFindings = options.baseline
    ? collectBaselineKnownFindings(options.baseline)
    : undefined;

  for (const report of reportList) {
    const vp = `${report.viewport.width}x${report.viewport.height}`;
    const push = (issue: object, result: SarifResult, isCls = false) => {
      if (knownFindings) {
        result.baselineState = isKnownBaselineFinding(knownFindings, issue, vp, isCls)
          ? 'unchanged'
          : 'new';
      }
      rawResults.push(result);
    };
    for (const issue of report.overflow) {
      push(issue, mapOverflowResult(report, issue, options));
    }
    for (const issue of report.sticky) {
      push(issue, mapStickyResult(report, issue, options));
    }
    for (const issue of report.stacking) {
      push(issue, mapStackingResult(report, issue, options));
    }
    for (const issue of report.cls) {
      push(issue, mapClsResult(report, issue, options), true);
    }
    for (const issue of report.touchTargets ?? []) {
      push(issue, mapTouchTargetResult(report, issue, options));
    }
    for (const issue of report.contrast ?? []) {
      push(issue, mapContrastResult(report, issue, options));
    }
  }

  const results =
    options.dedupeAcrossViewports === false ? rawResults : dedupeResults(rawResults);
  const usesSrcRoot = results.some((r) =>
    r.locations.some((l) => l.physicalLocation.artifactLocation.uriBaseId === SRCROOT),
  );
  const root = normalizeRoot(options.srcRoot);

  return {
    $schema: SARIF_SCHEMA_URL,
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'layout-scan',
            version: options.toolVersion ?? LAYOUT_SCAN_VERSION,
            informationUri: TOOL_INFO_URI,
            rules: SARIF_RULES,
          },
        },
        ...(usesSrcRoot
          ? {
              originalUriBaseIds: {
                [SRCROOT]: root
                  ? {
                      uri: `file://${encodeUriPath(root.startsWith('/') ? root : `/${root}`)}/`,
                    }
                  : { description: { text: 'Repository root directory.' } },
              },
            }
          : {}),
        results,
      },
    ],
  };
}
