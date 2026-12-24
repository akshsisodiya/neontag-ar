import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['shared/**/*.test.ts', 'server/**/*.test.ts', 'client/src/**/*.test.ts', 'client/motion-test/**/*.test.ts', 'scripts/**/*.test.{mjs,ts}'],
    environment: 'node',
    testTimeout: 20000,
  },
});
