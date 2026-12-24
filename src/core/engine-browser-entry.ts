// Entry bundled at build time into a standalone IIFE (see scripts/engine-source.mjs) that runs inside
// the audited page, through Playwright's `page.evaluate` or CDP `Runtime.evaluate`. Everything under
// `./engine` must stay free of runtime imports from Node-only or package code; types are fine.
export { auditPageInBrowser } from "./engine/audit-page";
