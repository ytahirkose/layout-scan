import { defineConfig } from 'vitest/config';
import { engineSourcePlugin } from './scripts/engine-source.mjs';

export default defineConfig({
  plugins: [engineSourcePlugin()],
  test: {
    environment: 'jsdom',
    // shared CI runners are several times slower than a developer machine
    testTimeout: 30_000,
    include: ['src/__tests__/**/*.test.ts'],
  },
});
