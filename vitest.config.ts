import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import { engineSourcePlugin } from "./scripts/engine-source.mjs";

export default defineConfig({
  plugins: [engineSourcePlugin()],
  test: {
    // shared CI runners are several times slower than a developer machine
    testTimeout: 30_000,
    // happy-dom for logic; `*.browser.test.*` run in real Chrome, because they depend on what only
    // a browser has: real layout, colors and layout shifts.
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "happy-dom",
          include: ["src/__tests__/**/*.test.{ts,tsx}"],
          exclude: ["**/*.browser.test.*"],
        },
      },
      {
        extends: true,
        test: {
          name: "browser",
          include: ["src/__tests__/**/*.browser.test.{ts,tsx}"],
          browser: {
            enabled: true,
            headless: true,
            screenshotFailures: false,
            // The installed Chrome, also on GitHub's runners: nothing to download.
            provider: playwright({ launchOptions: { channel: "chrome" } }),
            instances: [{ browser: "chromium" }],
          },
        },
      },
    ],
  },
});
