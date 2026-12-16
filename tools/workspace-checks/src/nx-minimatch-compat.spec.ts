import { workspaceRoot } from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** #1452: the root `postinstall` gives nx's minimatch 11 the `makeRe` nx 23 still calls. */

const SCRIPT = join(workspaceRoot, 'tools/postinstall/nx-minimatch-compat.mjs');
const read = (path: string): string => readFileSync(join(workspaceRoot, path), 'utf8');
const run = (root: string): void => {
  execFileSync(process.execPath, [SCRIPT, root], { stdio: 'pipe' });
};

describe('the nx minimatch compat patch', () => {
  const roots: string[] = [];

  function fixture(source: string): { root: string; entry: string } {
    const root = mkdtempSync(join(tmpdir(), 'nx-minimatch-'));
    roots.push(root);
    for (const name of ['nx', 'minimatch']) {
      mkdirSync(join(root, 'node_modules', name), { recursive: true });
      writeFileSync(join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name }));
    }
    const entry = join(root, 'node_modules/minimatch/index.js');
    writeFileSync(entry, source);
    return { root, entry };
  }

  afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

  it('is applied to the installed tree', () => {
    const nx = createRequire(join(workspaceRoot, 'node_modules/nx/package.json'));
    const { minimatch } = nx('minimatch') as {
      minimatch: {
        makeRe(pattern: string, options?: { dot: boolean }): { test(path: string): boolean };
      };
    };
    const matcher = minimatch.makeRe('libs/{shared,worker}/*', { dot: true });

    expect(matcher.test('libs/shared/.hidden')).toBe(true);
    expect(matcher.test('libs/console/ui')).toBe(false);
  });

  it('is the root postinstall', () => {
    const manifest = JSON.parse(read('package.json')) as { scripts: Record<string, string> };

    expect(manifest.scripts['postinstall']).toBe('node tools/postinstall/nx-minimatch-compat.mjs');
  });

  it.each(['Dockerfile', 'apps/runner/Dockerfile'])('%s copies the script before its npm ci', (path) => {
    const dockerfile = read(path);
    const copy = dockerfile.indexOf('\nCOPY tools/postinstall/nx-minimatch-compat.mjs ');

    expect(copy).toBeGreaterThan(-1);
    expect(copy).toBeLessThan(dockerfile.indexOf('&& npm ci'));
  });

  it('adds makeRe once', () => {
    const { root, entry } = fixture(
      'exports.Minimatch = class { match() { return true; } };\nexports.minimatch = () => true;\n',
    );
    run(root);
    const patched = readFileSync(entry, 'utf8');
    run(root);

    expect(patched).toContain('exports.minimatch.makeRe');
    expect(readFileSync(entry, 'utf8')).toBe(patched);
  });

  it('leaves a minimatch that has makeRe alone', () => {
    const source = 'exports.minimatch = { makeRe: () => /x/ };\n';
    const { root, entry } = fixture(source);
    run(root);

    expect(readFileSync(entry, 'utf8')).toBe(source);
  });

  it('fails the install when minimatch no longer has the class it needs', () => {
    const { root } = fixture('exports.minimatch = () => true;\n');

    expect(() => run(root)).toThrow(/exports no Minimatch/);
  });

  it('does nothing in a tree without nx', () => {
    const root = mkdtempSync(join(tmpdir(), 'nx-minimatch-'));
    roots.push(root);

    expect(() => run(root)).not.toThrow();
  });
});
