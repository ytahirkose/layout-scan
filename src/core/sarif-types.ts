import type { LayoutReportSetDiff } from "./diff";

export type SarifRuleId =
  | "layout-scan/overflow"
  | "layout-scan/broken-sticky"
  | "layout-scan/trapped-z-index"
  | "layout-scan/cls"
  | "layout-scan/touch-target"
  | "layout-scan/contrast";

export type SarifLevel = "error" | "warning" | "note";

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
  baselineState?: "new" | "unchanged";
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
  version: "2.1.0";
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
