import { build } from 'esbuild';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `tc-design` ships as one dependency-free ESM file for Node 22, like the runner: CI runs it here and the plugin's
 * designer step vendors the same file, so both judge a design with the one `checkDesignDoc` of `@shared/contracts`.
 */
const toolRoot = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = resolve(toolRoot, '../..');
export const outFile = join(workspaceRoot, 'dist/tools/tc-design/tc-design.mjs');

await build({
  absWorkingDir: workspaceRoot,
  entryPoints: [join(toolRoot, 'src/main.ts')],
  tsconfig: join(toolRoot, 'tsconfig.json'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'bundle',
  outfile: outFile,
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'warning',
});
