/// <reference types='vitest' />
import { resolve } from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Inside workerd with an in-memory D1 on the api Worker's migrations (as @worker/db's specs run), so the wake
// is tested against the schema that will be deployed.
export default defineConfig(async () => ({
  resolve: {
    tsconfigPaths: true,
  },
  root: import.meta.dirname,
  cacheDir: '../../../node_modules/.vite/libs/worker/orchestration',
  plugins: [
    cloudflareTest({
      miniflare: {
        compatibilityDate: '2026-08-15',
        d1Databases: ['DB'],
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(
            resolve(import.meta.dirname, '../../../apps/api/migrations'),
          ),
        },
      },
    }),
  ],
  test: {
    name: 'worker-orchestration',
    watch: false,
    globals: true,
    include: ['src/**/*.spec.ts'],
    setupFiles: ['src/test-setup.ts'],
    reporters: ['default'],
  },
}));
