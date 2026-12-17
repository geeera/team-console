/// <reference types='vitest' />
import { defineConfig } from 'vitest/config';

// A port of the plugin's run state: plain Node is enough; the api Worker's specs run it inside workerd.
export default defineConfig(() => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/worker/run-log',
  test: {
    name: 'worker-run-log',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    reporters: ['default'],
  },
}));
