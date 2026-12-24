import fs from "node:fs";
import path from "node:path";
import type { LayoutReport } from "../../types";
import { type AuditRun, doesReportFail } from "./run";

function writePngFile(filePath: string, bytes: Uint8Array): void {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, bytes);
}

/** Keeps one annotated screenshot per run: of the first failing viewport, else of the first one. */
export interface ScreenshotKeeper {
  /** Calls `capture` when a screenshot was requested and this report's is a better one. */
  offer: (report: LayoutReport, capture: () => Promise<Uint8Array | null>) => Promise<void>;
  /** Writes the kept screenshot to `--screenshot <path>`, if requested, and returns it. */
  finish: () => Uint8Array | null;
}

export function createScreenshotKeeper(run: AuditRun): ScreenshotKeeper {
  let kept: Uint8Array | null = null;
  let keptFromFailure = false;
  return {
    async offer(report, capture) {
      const failed = doesReportFail(report, run.maxCls, run.checkA11y);
      const wanted = run.screenshotPath || run.nav.captureScreenshot;
      if (!wanted || (kept && (keptFromFailure || !failed))) return;
      const bytes = await capture();
      if (!bytes) return;
      kept = bytes;
      keptFromFailure = failed;
    },
    finish() {
      if (run.screenshotPath && kept) writePngFile(run.screenshotPath, kept);
      return kept;
    },
  };
}
