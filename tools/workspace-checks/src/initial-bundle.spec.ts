import { workspaceRoot } from '@nx/devkit';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * What keeps the console's initial bundle under its 500 kB budget (#123), an error since #337.
 *
 * With code splitting, esbuild assigns modules to chunks by file reachability: a barrel line
 * `export { X } from './x'` makes `./x` part of the chunk of anyone who imports the barrel, used or not, so a lib
 * the app shell imports eagerly dragged every lazy page's kit primitives, the setup checklist and the CDK dialog into
 * `main`. A barrel made only of `export * from` lines, in a workspace whose sources are declared free of side effects,
 * is resolved name by name instead. These guards keep both halves in place; the build budget itself is the last one.
 */

function read(path: string): string {
  return readFileSync(join(workspaceRoot, path), 'utf8');
}

/** The barrels the shell reaches on the eager path that hold modules only lazy pages use. */
const STAR_ONLY_BARRELS = [
  'libs/console/shared/ui/src/index.ts',
  'libs/console/entities/project/src/index.ts',
  'libs/console/entities/push/src/index.ts',
  // #1037: named re-exports here put ~30 kB of contracts only lazy pages use into the shell's chunk.
  'libs/shared/contracts/src/index.ts',
  // #1213: the shell reaches these too; their named re-exports held ~10 kB that only lazy chunks use.
  'libs/shared/owner-grammar/src/index.ts',
  'libs/console/shared/platform/src/index.ts',
  'libs/console/shared/api/src/index.ts',
  'libs/console/shared/persisted-state/src/index.ts',
  'libs/console/entities/app-info/src/index.ts',
  'libs/console/features/install-app/src/index.ts',
  // #1524: a named re-export put the date formatters only lazy screens use into the shell's chunk.
  'libs/console/shared/i18n/src/index.ts',
  // #1552: the shell reads the runner help's entry and the app starts the help; the rest is lazy.
  'libs/console/entities/runner/src/index.ts',
  'libs/console/widgets/runner-help/src/index.ts',
  // #1316: the shell reads an item's number from the address; the item model is lazy.
  'libs/console/entities/item/src/index.ts',
];

/** Shipped sources: every `src/` under apps/ and libs/, without specs, stories, e2e specs and test setup. */
function shippedSources(): string[] {
  const skipped = /(\.spec|\.e2e|\.stories)\.ts$|(^|\/)test-setup\.ts$/;
  const walk = (dir: string, inSrc: boolean): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        return entry.name === 'node_modules' || entry.name.startsWith('.')
          ? []
          : walk(full, inSrc || entry.name === 'src');
      }
      const path = relative(workspaceRoot, full);
      return inSrc && path.endsWith('.ts') && !skipped.test(path) ? [path] : [];
    });
  return ['apps', 'libs'].flatMap((root) => walk(join(workspaceRoot, root), false));
}

const BARE_IMPORT = /^\s*import\s+['"]([^'"]+)['"]/gm;

describe('initial bundle (#123)', () => {
  it('declares the workspace sources free of side effects except stylesheets', () => {
    const pkg: unknown = JSON.parse(read('package.json'));

    expect(pkg).toMatchObject({ sideEffects: ['*.css'] });
  });

  // `sideEffects: ["*.css"]` lets the bundler drop any module none of whose exports is used, and a bare
  // `import 'x'` uses none: a polyfill, guard or interceptor registered that way would silently vanish from the build.
  it('has no bare side-effect import in shipped sources, stylesheets aside', () => {
    const sources = shippedSources();
    const bare = sources.flatMap((path) =>
      [...read(path).matchAll(BARE_IMPORT)]
        .map((match) => match[1] ?? '')
        .filter((specifier) => !specifier.endsWith('.css'))
        .map((specifier) => `${path}: import '${specifier}'`),
    );

    expect(sources.length).toBeGreaterThan(100);
    expect(bare).toEqual([]);
  });

  it.each(STAR_ONLY_BARRELS)('%s re-exports whole files only', (barrel) => {
    const statements = read(barrel)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('//'));

    expect(statements.length).toBeGreaterThan(0);
    for (const statement of statements) {
      expect(statement).toMatch(/^export \* from '\.\/[\w./-]+';$/);
    }
  });

  // `provideConsoleI18n()` holds the Russian catalogue inline for specs; in the app it is ~87 kB of `main` (#433).
  it('the app loads its i18n catalogues lazily, through provideConsoleAppI18n()', () => {
    const appSources = shippedSources().filter((path) => path.startsWith('apps/console/src/'));
    const inline = appSources.filter((path) => /\bprovideConsoleI18n\s*\(/.test(read(path)));

    expect(read('apps/console/src/app/app.config.ts')).toMatch(/\bprovideConsoleAppI18n\(\)/);
    expect(inline).toEqual([]);
  });

  // #1524: the CDK loads its overlay's structural styles itself before any overlay element exists (`OverlayContainer`,
  // `createOverlayRef`), so the overlay prebuilt sheet was ~2 kB of initial CSS twice over. `LiveAnnouncer` does not load
  // the visually-hidden rule, though: its element would show as a line under the shell without the a11y sheet.
  it('keeps the CDK overlay prebuilt sheet out of the global styles and the a11y one in', () => {
    const project = read('apps/console/project.json');

    expect(project).not.toContain('@angular/cdk/overlay-prebuilt.css');
    expect(project).toContain('node_modules/@angular/cdk/a11y-prebuilt.css');
  });

  it('fails the build over a 500 kB initial bundle and warns over 470 kB (#1213) and 4 kB per-component styles', () => {
    const project: unknown = JSON.parse(read('apps/console/project.json'));

    expect(project).toMatchObject({
      targets: {
        build: {
          configurations: {
            production: {
              budgets: expect.arrayContaining([
                expect.objectContaining({ type: 'initial', maximumWarning: '470kb', maximumError: '500kb' }),
                expect.objectContaining({ type: 'anyComponentStyle', maximumWarning: '4kb' }),
              ]),
            },
          },
        },
      },
    });
  });
});
