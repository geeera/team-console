/// <reference types='vitest' />
import { defineConfig } from 'vitest/config';

// Pure functions over GitHub JSON: plain Node is enough; the api Worker's specs run them inside workerd.
export default defineConfig(() => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/worker/read-models',
  test: {
    name: 'worker-read-models',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    reporters: ['default'],
  },
}));
