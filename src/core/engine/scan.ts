import type {
  ClsIssue,
  ContrastIssue,
  LayoutReport,
  LayoutScanOptions,
  StackingIssue,
  StickyIssue,
} from "../../types";
import { computeClsScore } from "./cls";
import { inspectContrastForElement } from "./contrast";
import { getLayoutViewport, isBrowser } from "./dom";
import { withIgnoreSelectors } from "./ignore";
import { createOverflowCollector } from "./overflow";
import { createScanContext } from "./scan-context";
import { inspectStackingForElement } from "./stacking";
import { inspectStickyForElement } from "./sticky";
import {
  buildTouchTargetIssues,
  collectTouchCandidate,
  type InteractiveCandidate,
  resolveMinTouchTargetPx,
} from "./touch-target";
import { isRendered } from "./visibility";
import { DEFAULT_MAX_DEPTH, walkElements } from "./walk";

/** Full single-pass scan. Outside a browser it returns an empty report. */
export function scanLayoutSync(
  options: LayoutScanOptions = {},
  clsHistory: ClsIssue[] = [],
  includeRefs = true,
  clsTotalOverride?: number,
): LayoutReport {
  if (!isBrowser()) return createSsrReport();
  return withIgnoreSelectors(options.ignoreSelectors, () =>
    scanDocument(options, clsHistory, includeRefs, clsTotalOverride),
  );
}

function createSsrReport(): LayoutReport {
  return {
    url: "ssr",
    timestamp: Date.now(),
    viewport: { width: 0, height: 0 },
    clsTotal: 0,
    cls: [],
    overflow: [],
    sticky: [],
    stacking: [],
    touchTargets: [],
    contrast: [],
    totalIssues: 0,
  };
}

function scanDocument(
  options: LayoutScanOptions,
  clsHistory: ClsIssue[],
  includeRefs: boolean,
  clsTotalOverride?: number,
): LayoutReport {
  const root = options.root ?? document;
  const overflowTolerance = options.overflowTolerance ?? 1;
  const minZIndexThreshold = options.minZIndexThreshold ?? 50;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const checkTouchTargets = options.checkTouchTargets !== false;
  const checkContrast = options.checkContrast !== false;

  const { width: viewportWidth, height: viewportHeight } = getLayoutViewport();
  const minTouchTargetPx = resolveMinTouchTargetPx(viewportWidth, options.minTouchTargetPx);

  const ctx = createScanContext();
  const overflowCollector = createOverflowCollector(
    viewportWidth,
    overflowTolerance,
    ctx,
    includeRefs,
  );
  const sticky: StickyIssue[] = [];
  const stacking: StackingIssue[] = [];
  const interactiveCandidates: InteractiveCandidate[] = [];
  const contrast: ContrastIssue[] = [];

  walkElements(
    root,
    maxDepth,
    (el) => {
      if (el === document.documentElement || el === document.body) return;

      const style = ctx.getStyle(el);
      if (!style) return;
      overflowCollector.noteInvisible(el, style);
      if (!isRendered(el, style, ctx)) return;
      overflowCollector.inspect(el, style);

      const stickyIssues = inspectStickyForElement(el, style, ctx, includeRefs);
      for (const sIssue of stickyIssues) sticky.push(sIssue);

      const stackingIssue = inspectStackingForElement(
        el,
        style,
        minZIndexThreshold,
        ctx,
        includeRefs,
      );
      if (stackingIssue) stacking.push(stackingIssue);

      if (checkTouchTargets) {
        collectTouchCandidate(el, style, ctx, interactiveCandidates);
      }

      if (checkContrast) {
        const contrastIssue = inspectContrastForElement(el, style, ctx, includeRefs);
        if (contrastIssue) contrast.push(contrastIssue);
      }
    },
    overflowCollector.noteIgnored,
  );

  const { issues: overflow, omitted } = overflowCollector.finish(root === document);

  const touchTargets = checkTouchTargets
    ? buildTouchTargetIssues(interactiveCandidates, minTouchTargetPx, ctx, includeRefs)
    : [];

  // `startLayoutScan` keeps only the most recent shifts but tracks the exact session-window
  // maximum separately, so it passes that total in.
  const clsTotal =
    typeof clsTotalOverride === "number" && Number.isFinite(clsTotalOverride)
      ? Math.max(clsTotalOverride, computeClsScore(clsHistory))
      : computeClsScore(clsHistory);

  return {
    url: window.location?.href ?? "about:blank",
    timestamp: Date.now(),
    viewport: { width: viewportWidth, height: viewportHeight },
    clsTotal,
    cls: [...clsHistory],
    overflow,
    sticky,
    stacking,
    touchTargets,
    contrast,
    ...(omitted > 0 ? { omittedContentOverflows: omitted } : {}),
    totalIssues:
      overflow.length +
      sticky.length +
      stacking.length +
      clsHistory.length +
      touchTargets.length +
      contrast.length,
  };
}
