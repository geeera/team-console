/// <reference types='vitest' />
import { defineConfig } from 'vitest/config';

// The client takes its fetch as an argument: plain Node is enough; the api Worker's specs run it inside workerd.
export default defineConfig(() => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/worker/routines',
  test: {
    name: 'worker-routines',
    watch: false,
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    reporters: ['default'],
  },
}));
