import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * What the plugin's designer step vendors (#1172): `tc-design.mjs` and the renderer page (`renderer.html`, the
 * document the api Worker serves at `/design-renderer/`), with their sha256 and the commit they were built from, so
 * the plugin's copy can be checked against this repository at its console lock.
 *
 *   npx nx run tc-design:vendor   →   dist/tools/tc-design/vendor/{tc-design.mjs, renderer.html, SOURCE.json}
 */
const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const out = join(workspaceRoot, 'dist/tools/tc-design/vendor');
const cli = readFileSync(join(workspaceRoot, 'dist/tools/tc-design/tc-design.mjs'));
const page = JSON.parse(
  readFileSync(join(workspaceRoot, 'dist/apps/design-renderer/page/page.json'), 'utf8'),
);
if (typeof page.html !== 'string' || !page.html.startsWith('<!doctype html>')) {
  throw new Error('dist/apps/design-renderer/page/page.json has no renderer page');
}
const renderer = Buffer.from(page.html, 'utf8');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspaceRoot, encoding: 'utf8' }).trim();
// The instance's own repository (#106: never a literal): GITHUB_REPOSITORY in CI, else the origin remote.
const remote = execFileSync('git', ['remote', 'get-url', 'origin'], {
  cwd: workspaceRoot,
  encoding: 'utf8',
}).trim();
const repository =
  process.env.GITHUB_REPOSITORY ?? /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(remote)?.[1];
if (repository === undefined) throw new Error(`cannot tell the repository from the origin remote ${remote}`);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'tc-design.mjs'), cli);
writeFileSync(join(out, 'renderer.html'), renderer);
writeFileSync(
  join(out, 'SOURCE.json'),
  `${JSON.stringify(
    {
      repository,
      commit,
      files: { 'tc-design.mjs': sha256(cli), 'renderer.html': sha256(renderer) },
    },
    null,
    2,
  )}\n`,
);
process.stdout.write(`tc-design vendor: ${out} at ${commit}\n`);
