/**
 * React component and source location metadata extracted from a React Fiber node.
 */
export interface ReactSourceInfo {
  /** Resolved React component display name or function/class name. */
  componentName: string;
  /** Source file path or URL if `_debugStack` (React 19) or `_debugSource` (React 18) is present. */
  fileName?: string;
  /** 1-based line number in the source file. */
  lineNumber?: number;
  /** 1-based column number in the source file. */
  columnNumber?: number;
}

/**
 * Metadata describing an element that establishes a CSS stacking context.
 */
export interface StackingContextInfo {
  /** Unique readable CSS selector path for the stacking context element. */
  selector: string;
  /** Lowercase HTML tag name. */
  tagName: string;
  /** Computed `z-index` string (e.g. `'auto'`, `'10'`). */
  zIndex: string;
  /** Parsed integer `z-index` if numeric, otherwise `null`. */
  numericZIndex: number | null;
  /** Human-readable CSS rule reason explaining why this element creates a stacking context. */
  reason: string;
  /** CSS property responsible for establishing the stacking context. */
  property: string;
  /** Computed value of the CSS property. */
  value: string;
  /** Optional React component source owning this element. */
  reactSource?: ReactSourceInfo;
}

/**
 * Full diagnostic report for a single element's `z-index` and stacking context chain.
 */
export interface StackingDiagnosis {
  /** Selector of the inspected element. */
  elementSelector: string;
  /** Computed `z-index` string of the inspected element. */
  zIndex: string;
  /** Parsed integer `z-index` if numeric, otherwise `null`. */
  numericZIndex: number | null;
  /** Optional React component source owning the inspected element. */
  reactSource?: ReactSourceInfo;
  /** Ancestor stacking contexts wrapping the element, from nearest to outermost non-root ancestor. */
  stackingChain: StackingContextInfo[];
  /** Nearest non-root ancestor stacking context trapping the element's `z-index`, or `null` if untrapped. */
  trappedBy: StackingContextInfo | null;
  /** Concise explanation of why the `z-index` is trapped or untrapped. */
  rootCause: string;
  /** Actionable 1-line fix recommendation. */
  suggestedFix: string;
}

/**
 * Detected trapped `z-index` issue where a high `z-index` or `position: fixed` element
 * is scoped inside an unexpected ancestor stacking context.
 */
export interface StackingIssue {
  type: 'stacking';
  /**
   * Severity classification: `'high'` when `position: fixed` is captured by an ancestor property;
   * `'medium'` when a trapped `z-index` has an overlapping competitor painting above its stacking context;
   * `'low'` when the trap is latent (no overlapping competitor found at scan time). Latent traps do not
   * fail `expectNoLayoutBugs` / `layout-scan check` unless `failOn.latentStacking` is enabled.
   */
  severity?: 'high' | 'medium' | 'low';
  /** Selector of the trapped element. */
  selector: string;
  /** Numeric `z-index` of the trapped element (or `0` for `position: fixed` with `z-index: auto`). */
  zIndex: number;
  /** Selector of the nearest ancestor stacking context trapping this element. */
  trappedBySelector: string;
  /** Reason the ancestor establishes a stacking context. */
  trappedByReason: string;
  /** CSS property on the ancestor that created the stacking context. */
  trappedByProperty: string;
  /** CSS property value on the ancestor. */
  trappedByValue: string;
  /** Computed `z-index` on the ancestor. */
  trappedByZIndex: string;
  /** Full non-root ancestor stacking context chain. */
  stackingChain: StackingContextInfo[];
  /**
   * Selector of an overlapping element that paints above the trapping stacking context
   * (and therefore above this element regardless of its own `z-index`), when one was found.
   */
  competitorSelector?: string;
  /** Optional React source of the trapped element. */
  reactSource?: ReactSourceInfo;
  /** Optional React source of the trapping ancestor. */
  trappedByReactSource?: ReactSourceInfo;
  /** Human-readable description of the trap. */
  message: string;
  /** Actionable 1-line fix recommendation. */
  suggestedFix: string;
  /** Non-enumerable runtime WeakRef to the exact DOM node (in-browser HUD only). */
  elementRef?: WeakRef<Element>;
  /** Non-enumerable runtime WeakRef to the trapping ancestor DOM node (in-browser HUD only). */
  trappedByElementRef?: WeakRef<Element>;
}

/**
 * Categorized reason why a `position: sticky` element cannot stick.
 */
export type StickyFailureReason = 'ancestor-overflow' | 'missing-inset' | 'no-scroll-room';

/**
 * Detected broken `position: sticky` element diagnostic.
 */
export interface StickyIssue {
  type: 'sticky';
  /** Selector of the `position: sticky` element. */
  selector: string;
  /** Specific failure mode. */
  reason: StickyFailureReason;
  /** Selector of the blocking ancestor (when `reason === 'ancestor-overflow'` or `'no-scroll-room'`). */
  blockingSelector?: string;
  /** Overflow CSS property name (`overflow`, `overflow-x`, `overflow-y`) blocking sticky. */
  overflowProperty?: string;
  /** Overflow CSS value (`hidden`, `auto`, `scroll`). */
  overflowValue?: string;
  /** Optional React source of the sticky element. */
  reactSource?: ReactSourceInfo;
  /** Optional React source of the blocking ancestor. */
  blockingReactSource?: ReactSourceInfo;
  /** Human-readable explanation of why sticky positioning fails. */
  message: string;
  /** Actionable 1-line fix recommendation. */
  suggestedFix: string;
  /** Non-enumerable runtime WeakRef to the exact sticky DOM node (in-browser HUD only). */
  elementRef?: WeakRef<Element>;
  /** Non-enumerable runtime WeakRef to the blocking DOM node (in-browser HUD only). */
  blockingElementRef?: WeakRef<Element>;
}

/**
 * Detected horizontal viewport overflow issue.
 */
export interface OverflowIssue {
  type: 'overflow';
  /**
   * What overflows (since `1.6.0`; absent in older reports, which means `'box'`):
   * `'box'` — the element's own border box crosses the viewport edge;
   * `'content'` — the box fits, but its `overflow-x: visible` content (long unbreakable text,
   * `<pre>` lines, fixed-width tables) spills past the edge;
   * `'document'` — the page scrolls horizontally but no element could be isolated.
   */
  kind?: 'box' | 'content' | 'document';
  /** Selector of the overflowing element. */
  selector: string;
  /** Pixels extending past the viewport boundary. */
  overflowPx: number;
  /** Overflow side relative to the viewport. */
  direction: 'right' | 'left' | 'both';
  /** Bounding geometry snapshot. */
  rect: {
    left: number;
    right: number;
    width: number;
  };
  /** Viewport width (`document.documentElement.clientWidth`) used for comparison. */
  viewportWidth: number;
  /** Optional React source of the overflowing element. */
  reactSource?: ReactSourceInfo;
  /** Human-readable description of the overflow. */
  message: string;
  /** Actionable 1-line fix recommendation. */
  suggestedFix: string;
  /** Non-enumerable runtime WeakRef to the exact overflowing DOM node (in-browser HUD only). */
  elementRef?: WeakRef<Element>;
}

/**
 * Bounding rect snapshot used inside CLS layout shift source records.
 */
export interface ClsRectSnapshot {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Individual shifted DOM node recorded in a `layout-shift` entry.
 */
export interface ClsSourceInfo {
  /** Selector of the element that shifted. */
  selector: string;
  /** Element rect before the layout shift. */
  previousRect: ClsRectSnapshot;
  /** Element rect after the layout shift. */
  currentRect: ClsRectSnapshot;
  /** Horizontal shift delta in pixels (`currentRect.x - previousRect.x`). */
  dx: number;
  /** Vertical shift delta in pixels (`currentRect.y - previousRect.y`). */
  dy: number;
  /** Optional React source of the shifted element. */
  reactSource?: ReactSourceInfo;
  /** Non-enumerable runtime WeakRef to the exact shifted DOM node (in-browser HUD only). */
  elementRef?: WeakRef<Element>;
}

/**
 * Detected Cumulative Layout Shift (`layout-shift`) entry without recent user input.
 */
export interface ClsIssue {
  type: 'cls';
  /** Shift impact score reported by the browser PerformanceObserver. */
  value: number;
  /** High-resolution timestamp (`entry.startTime`) in milliseconds. */
  startTime: number;
  /** Always `false` for reported shifts (recent-input shifts are filtered out). */
  hadRecentInput: boolean;
  /** Elements involved in this shift along with displacement vectors. */
  sources: ClsSourceInfo[];
  /** Human-readable summary of the layout shift. */
  message: string;
  /** Actionable 1-line fix recommendation. */
  suggestedFix: string;
}

/**
 * Detected undersized or crowded interactive touch target (WCAG 2.2 SC 2.5.8).
 */
export interface TouchTargetIssue {
  type: 'touch-target';
  /** Selector of the undersized interactive element. */
  selector: string;
  /** Rendered width in CSS pixels (rounded to 1 decimal). */
  width: number;
  /** Rendered height in CSS pixels (rounded to 1 decimal). */
  height: number;
  /** Minimum required target dimension in CSS pixels (`44` default on mobile/tablet `<= 1024px`, `24` on desktop). */
  minRequired: number;
  /**
   * `'error'` when the target fails WCAG 2.2 AA SC 2.5.8: smaller than `24px` AND the spacing
   * exception fails (its 24px circle intersects another target or another undersized target's
   * circle). `'warning'` when `>= 24px` but `< minRequired`, or when `< 24px` but the spacing
   * exception passes (`spacingException: true`).
   */
  severity: 'error' | 'warning';
  /**
   * `true` when the target is `< 24px` and fails the WCAG 2.5.8 spacing exception because of a
   * nearby non-nested interactive neighbor (`nearestNeighborSelector`).
   */
  crowded?: boolean;
  /**
   * `true` when the target is `< 24px` but passes WCAG 2.2 AA through the SC 2.5.8 spacing
   * exception (no other target within its 24px circle). Reported as a `'warning'`.
   */
  spacingException?: boolean;
  /** Selector of the nearest interactive neighbor within `24px` (when crowded). */
  nearestNeighborSelector?: string;
  /** Edge-to-edge Euclidean gap in CSS pixels to the nearest interactive neighbor. */
  nearestNeighborGapPx?: number;
  /** Optional React source of the interactive element. */
  reactSource?: ReactSourceInfo;
  /** Human-readable description of the undersized target. */
  message: string;
  /** Actionable 1-line fix recommendation. */
  suggestedFix: string;
  /** Non-enumerable runtime WeakRef to the exact DOM node (in-browser HUD only). */
  elementRef?: WeakRef<Element>;
}

/**
 * Detected low-contrast text element (WCAG 2.1/2.2 SC 1.4.3).
 */
export interface ContrastIssue {
  type: 'contrast';
  /** Selector of the element with insufficient text contrast. */
  selector: string;
  /** Resolved effective foreground color serialized as `#rrggbb`. */
  foregroundColor: string;
  /** Alpha-composited background color serialized as `#rrggbb`. */
  backgroundColor: string;
  /** Computed WCAG relative luminance contrast ratio (floored to 2 decimals). */
  contrastRatio: number;
  /** Required minimum WCAG AA contrast ratio (`4.5` normal text, `3` large text). */
  requiredRatio: number;
  /** Computed font size in CSS pixels. */
  fontSizePx: number;
  /** `true` when text qualifies as WCAG large text (`>= 24px`, or `>= 18.66px` bold). */
  isLargeText: boolean;
  /** Deterministic compliant foreground hex color fix (`#rrggbb`) meeting `requiredRatio`. */
  suggestedColor: string;
  /** Truncated sample of direct text content (max 60 characters). */
  textSample?: string;
  /** Optional React source of the element. */
  reactSource?: ReactSourceInfo;
  /** Human-readable description of the contrast failure. */
  message: string;
  /** Actionable 1-line fix recommendation. */
  suggestedFix: string;
  /** Non-enumerable runtime WeakRef to the exact DOM node (in-browser HUD only). */
  elementRef?: WeakRef<Element>;
}

/**
 * Complete layout diagnostic report produced by `scanLayout` or `auditPageLayout`.
 */
export interface LayoutReport {
  /** Current page URL (or `'ssr'` when evaluated outside a browser). */
  url: string;
  /** Epoch timestamp in milliseconds when the scan ran. */
  timestamp: number;
  /** Layout viewport dimensions at scan time. */
  viewport: {
    width: number;
    height: number;
  };
  /** Maximum Core Web Vitals CLS session window score (1s gap, 5s max window) across non-input shifts. */
  clsTotal: number;
  /** Recorded CLS layout shift entries. */
  cls: ClsIssue[];
  /** Detected horizontal overflow elements. */
  overflow: OverflowIssue[];
  /** Detected broken `position: sticky` elements. */
  sticky: StickyIssue[];
  /** Detected trapped high `z-index` or captured `position: fixed` elements. */
  stacking: StackingIssue[];
  /** Detected undersized or crowded interactive touch targets (optional for backwards compatibility with 1.3 reports). */
  touchTargets?: TouchTargetIssue[];
  /** Detected WCAG low-contrast text elements (optional for backwards compatibility with 1.3 reports). */
  contrast?: ContrastIssue[];
  /**
   * Number of `kind: 'content'` overflow findings left out of `overflow` because a scan lists at
   * most 100 of them (the largest first). Absent when nothing was omitted. Since `1.6.0`.
   */
  omittedContentOverflows?: number;
  /** Total count across all detected issue arrays. */
  totalIssues: number;
}

/**
 * Configuration options for `scanLayout` and `startLayoutScan`.
 */
export interface LayoutScanOptions {
  /** Root element or document to scan. Defaults to `document`. */
  root?: Element | Document;
  /** Horizontal pixel tolerance before flagging overflow. Defaults to `1`. */
  overflowTolerance?: number;
  /** Minimum `z-index` value considered high enough to flag when trapped. Defaults to `50`. */
  minZIndexThreshold?: number;
  /** Maximum DOM traversal depth (open shadow roots count as one level). Defaults to `200`. */
  maxDepth?: number;
  /** Check interactive element touch target sizes (WCAG 2.2 SC 2.5.8). Defaults to `true`. */
  checkTouchTargets?: boolean;
  /** Check text color contrast against composited backgrounds (WCAG 2.1/2.2 SC 1.4.3). Defaults to `true`. */
  checkContrast?: boolean;
  /** Explicit minimum touch target dimension in CSS pixels (default: `44` on viewports `<= 1024px`, `24` otherwise). */
  minTouchTargetPx?: number;
  /**
   * Extra CSS selectors to exclude from every detector (matching elements and their subtrees are
   * skipped, exactly like the `data-layout-scan-ignore` attribute). Useful for third-party
   * widgets, ads, or known issues you cannot fix yet. Invalid selectors throw a descriptive error.
   * @example ['#intercom-container', '.cookie-banner', '[data-testid="ad-slot"]']
   */
  ignoreSelectors?: string[];
  /** Whether `startLayoutScan` mounts the Shadow DOM diagnostic HUD. Defaults to `true`. */
  overlay?: boolean;
  /** Whether `startLayoutScan` observes CLS layout shifts via `PerformanceObserver`. Defaults to `true`. */
  trackCls?: boolean;
  /** Callback invoked whenever a scan or rescan completes. */
  onReport?: (report: LayoutReport) => void;
  /** Callback invoked whenever a new non-input CLS shift occurs. */
  onClsShift?: (shift: ClsIssue, report: LayoutReport) => void;
}

/**
 * Configuration options for Playwright/Puppeteer page layout audits.
 */
export interface PlaywrightAuditOptions {
  /** Horizontal pixel tolerance before flagging overflow. Defaults to `1`. */
  overflowTolerance?: number;
  /** Minimum `z-index` value considered high enough to flag when trapped. Defaults to `50`. */
  minZIndexThreshold?: number;
  /** Maximum DOM traversal depth (open shadow roots count as one level). Defaults to `200`. */
  maxDepth?: number;
  /** Check interactive element touch target sizes (WCAG 2.2 SC 2.5.8). Defaults to `true`. */
  checkTouchTargets?: boolean;
  /** Check text color contrast against composited backgrounds (WCAG 2.1/2.2 SC 1.4.3). Defaults to `true`. */
  checkContrast?: boolean;
  /** Explicit minimum touch target dimension in CSS pixels (default: `44` on viewports `<= 1024px`, `24` otherwise). */
  minTouchTargetPx?: number;
  /**
   * Extra CSS selectors to exclude from every detector (matching elements and their subtrees are
   * skipped, exactly like the `data-layout-scan-ignore` attribute). Useful for third-party
   * widgets, ads, or known issues you cannot fix yet. Invalid selectors throw a descriptive error.
   * @example ['#intercom-container', '.cookie-banner', '[data-testid="ad-slot"]']
   */
  ignoreSelectors?: string[];
  /**
   * Maximum allowed CLS total before `expectNoLayoutBugs` fails. Defaults to `0.1`.
   * `auditPageLayout` never throws; use `isLayoutReportFailing(report, { maxCls })` to get a verdict.
   */
  maxCls?: number;
  /** Wait duration in milliseconds to observe additional CLS shifts inside the page. Defaults to `0`. */
  waitForClsMs?: number;
  /**
   * Categories that cause `expectNoLayoutBugs` to throw.
   * `overflow`, `sticky`, `stacking`, `cls` default to `true`.
   * `latentStacking`, `touchTargets`, and `contrast` default to `false` (opt-in).
   */
  failOn?: {
    overflow?: boolean;
    sticky?: boolean;
    stacking?: boolean;
    cls?: boolean;
    /** Also fail on latent (`severity: 'low'`) stacking traps. Defaults to `false`. */
    latentStacking?: boolean;
    /** Also fail on touch target size issues. Defaults to `false`. */
    touchTargets?: boolean;
    /** Also fail on WCAG contrast issues. Defaults to `false`. */
    contrast?: boolean;
  };
}

/**
 * Minimal options accepted by Playwright/Puppeteer `page.screenshot(...)`.
 */
export interface PageScreenshotOptions {
  path?: string;
  fullPage?: boolean;
  type?: 'png' | 'jpeg';
}

/**
 * Minimal structural interface compatible with Playwright and Puppeteer `Page` instances.
 */
export interface PageLike {
  /** Executes a function inside the browser page context. */
  evaluate<R, Arg = unknown>(
    pageFunction: (arg: Arg) => R | Promise<R>,
    arg?: Arg,
  ): Promise<R>;
  /** Optional helper returning the current page URL. */
  url?: () => string;
  /** Optional Playwright/Puppeteer screenshot helper. */
  screenshot?: (options?: PageScreenshotOptions) => Promise<Uint8Array>;
}

export type {
  AgentSnapshot,
  AgentSnapshotCategory,
  AgentSnapshotIssueItem,
  AgentSnapshotOptions,
} from './core/agent-snapshot';
export type { LayoutVerdictOptions } from './core/verdict';
export type {
  DiffCategoryResult,
  DiffLayoutReportsOptions,
  LayoutReportDiff,
  LayoutReportSetDiff,
} from './core/diff';
export type {
  FormatSarifOptions,
  SarifLevel,
  SarifLocation,
  SarifLog,
  SarifMessage,
  SarifResult,
  SarifRule,
  SarifRuleId,
  SarifRun,
} from './core/sarif';
