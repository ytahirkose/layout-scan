import { defineConfig } from 'vitest/config';
import { engineSourceVitePlugin } from './scripts/engine-source.mjs';

export default defineConfig({
  plugins: [engineSourceVitePlugin()],
  test: {
    environment: 'jsdom',
    include: ['src/__tests__/**/*.test.ts'],
  },
});
