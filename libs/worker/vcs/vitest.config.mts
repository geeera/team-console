/// <reference types='vitest' />
import { defineConfig } from 'vitest/config';

// Types and the error model only: plain Node is enough.
export default defineConfig(() => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/worker/vcs',
  test: {
    name: 'worker-vcs',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    reporters: ['default'],
  },
}));
