# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-05

### Added
- Full W3C CSS stacking-context analyzer (`getStackingContextReason`, `diagnoseStackingContext`, `findTrappedZIndexElements`) covering 15+ CSS triggers (`transform`, `opacity < 1`, `filter`, `backdrop-filter`, `perspective`, `clip-path`, `mask`, `isolation: isolate`, `mix-blend-mode`, `contain`, `will-change`, flex/grid child + `z-index`, positioned + `z-index`, `fixed`/`sticky`, `container-type`).
- React fiber source extraction (`extractReactSource`) for component names and `_debugSource` file/line locations.
- Broken `position: sticky` detector (`findBrokenSticky`) catching ancestor `overflow` blockers (`hidden`, `clip`, `auto`, `scroll`), missing inset properties, and zero scroll-room containers.
- Mobile horizontal overflow detector (`findOverflowElements`) with clipped-ancestor exclusion to avoid false positives.
- Cumulative Layout Shift (CLS) tracker (`observeLayoutShifts`) using `PerformanceObserver('layout-shift')` with `hadRecentInput` filtering and `dx`/`dy` vector data.
- Isolated Shadow DOM HUD (`startLayoutScan` / `stopLayoutScan`) with click-to-inspect `z-index` trap diagnostics, highlight overlays, and 1-click Copy for Agent.
- Agent-friendly structured diagnostic formatter (`formatForAgent`).
- Self-contained Playwright/Puppeteer CI guard (`layout-scan/playwright`: `auditPageLayout`, `expectNoLayoutBugs`).
- Zero-dependency CLI (`layout-scan --ci`, `--snippet`, `--agent-prompt`).
