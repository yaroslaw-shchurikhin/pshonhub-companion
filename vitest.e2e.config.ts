import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.ts'],
    testTimeout: 120000,
    hookTimeout: 180000,
    fileParallelism: false,
    sequence: { concurrent: false },
    bail: 0,
  },
});
