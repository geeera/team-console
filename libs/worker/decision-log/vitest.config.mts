/// <reference types='vitest' />
import { defineConfig } from 'vitest/config';

// Pure model (no D1): plain Node; the db and api specs run it inside workerd with real FTS5.
export default defineConfig(() => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/worker/decision-log',
  test: {
    name: 'worker-decision-log',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    reporters: ['default'],
  },
}));
