import type { PageAuditInput } from "../../core/page-audit";
import { isLayoutReportFailing } from "../../core/verdict";
import type { LayoutReport } from "../../types";
import type { ViewportSpec } from "../types";
import type { NavigationPolicy } from "./navigation";

/** One audit as both browser backends (Playwright and the Chrome/Edge fallback) need it. */
export interface AuditRun {
  /** Normalized URL. */
  url: string;
  viewports: ViewportSpec[];
  auditInput: PageAuditInput;
  maxCls: number;
  checkA11y: boolean;
  screenshotPath: string | undefined;
  nav: NavigationPolicy;
}

/** What a backend returns: one report per viewport and the annotated screenshot, if requested. */
export interface AuditRunResult {
  reports: LayoutReport[];
  screenshot: Uint8Array | null;
}

export function doesReportFail(report: LayoutReport, maxCls: number, checkA11y = false): boolean {
  return isLayoutReportFailing(report, {
    maxCls,
    failOn: checkA11y ? { touchTargets: true, contrast: true } : {},
  });
}
