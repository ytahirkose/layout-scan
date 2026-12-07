import { LAYOUT_SCAN_VERSION } from './version';
import type {
  ClsIssue,
  LayoutReport,
  OverflowIssue,
  ReactSourceInfo,
  StackingIssue,
  StickyIssue,
} from '../types';

export type SarifRuleId =
  | 'layout-scan/overflow'
  | 'layout-scan/broken-sticky'
  | 'layout-scan/trapped-z-index'
  | 'layout-scan/cls';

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
    };
    region?: {
      startLine: number;
      startColumn?: number;
    };
  };
  logicalLocations?: Array<{
    name: string;
    kind: string;
  }>;
}

export interface SarifResult {
  ruleId: SarifRuleId;
  level: SarifLevel;
  message: SarifMessage;
  locations: SarifLocation[];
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
];

function normalizeArtifactUri(raw: string): string {
  return raw.replace(/\\/g, '/');
}

function buildLocation(
  reportUrl: string,
  reactSource?: ReactSourceInfo,
): SarifLocation {
  const uri = reactSource?.fileName
    ? normalizeArtifactUri(reactSource.fileName)
    : reportUrl || 'about:blank';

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
      artifactLocation: { uri },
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

  if (reactSource?.componentName) {
    location.logicalLocations = [
      {
        name: reactSource.componentName,
        kind: 'component',
      },
    ];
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

function mapOverflowResult(report: LayoutReport, issue: OverflowIssue): SarifResult {
  return {
    ruleId: 'layout-scan/overflow',
    level: 'error',
    message: {
      text: `${issue.message} Suggested fix: ${issue.suggestedFix}`,
    },
    locations: [buildLocation(report.url, issue.reactSource)],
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

function mapStickyResult(report: LayoutReport, issue: StickyIssue): SarifResult {
  return {
    ruleId: 'layout-scan/broken-sticky',
    level: 'warning',
    message: {
      text: `${issue.message} Suggested fix: ${issue.suggestedFix}`,
    },
    locations: [buildLocation(report.url, issue.reactSource)],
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

function mapStackingResult(report: LayoutReport, issue: StackingIssue): SarifResult {
  return {
    ruleId: 'layout-scan/trapped-z-index',
    level: issue.severity === 'high' ? 'error' : 'warning',
    message: {
      text: `${issue.message} Suggested fix: ${issue.suggestedFix}`,
    },
    locations: [buildLocation(report.url, issue.reactSource)],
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
    },
  };
}

function mapClsResult(report: LayoutReport, issue: ClsIssue): SarifResult {
  const primarySource = issue.sources[0];
  const selector = primarySource?.selector ?? 'document';
  const reactSource = primarySource?.reactSource;
  return {
    ruleId: 'layout-scan/cls',
    level: issue.value >= 0.1 ? 'error' : 'warning',
    message: {
      text: `${issue.message} Suggested fix: ${issue.suggestedFix}`,
    },
    locations: [buildLocation(report.url, reactSource)],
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

/**
 * Exports one or more `LayoutReport` instances as a SARIF 2.1.0 log suitable for
 * GitHub Code Scanning (`upload-sarif`).
 */
export function formatSarif(
  reports: LayoutReport | LayoutReport[],
  options: FormatSarifOptions = {},
): SarifLog {
  const reportList = Array.isArray(reports) ? reports : [reports];
  const results: SarifResult[] = [];

  for (const report of reportList) {
    for (const issue of report.overflow) {
      results.push(mapOverflowResult(report, issue));
    }
    for (const issue of report.sticky) {
      results.push(mapStickyResult(report, issue));
    }
    for (const issue of report.stacking) {
      results.push(mapStackingResult(report, issue));
    }
    for (const issue of report.cls) {
      results.push(mapClsResult(report, issue));
    }
  }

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
        results,
      },
    ],
  };
}
