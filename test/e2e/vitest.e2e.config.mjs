import { defineConfig } from 'vitest/config';

// Real-browser end-to-end tests against the built CLI (`npm run build` first).
// Offline: fixtures are served from 127.0.0.1. Skips cleanly when no Chrome/Edge/Chromium is
// found, unless LAYOUT_SCAN_E2E=1 (CI), where a missing browser is a failure.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/e2e/**/*.e2e.test.mjs'],
    testTimeout: 90_000,
    hookTimeout: 30_000,
  },
});
