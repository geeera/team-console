import { workspaceRoot } from '@nx/devkit';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * #1261: tc-design's tokens.spec reads UI-kit files from disk, which no import edge shows to Nx. Unless each is a
 * `test` input, a change to it alone leaves tc-design out of `affected` and the spec breaks on dev unnoticed.
 */
const read = (path: string): string => readFileSync(join(workspaceRoot, path), 'utf8');

const spec = read('tools/tc-design/src/tokens.spec.ts');
const kit = /const KIT = join\(import\.meta\.dirname, '\.\.\/\.\.\/\.\.\/([^']+)'\)/.exec(spec)?.[1];
const kitFiles = [...spec.matchAll(/join\(KIT, '([^']+)'\)/g)].flatMap((match) => match[1] ?? []);
const project = JSON.parse(read('tools/tc-design/project.json')) as {
  readonly targets: { readonly test?: { readonly inputs?: readonly unknown[] } };
};

describe('tc-design test inputs', () => {
  it('finds the kit files tokens.spec reads', () => {
    expect(kit).toBeDefined();
    expect(kitFiles).toContain('tokens/tokens.css');
  });

  it.each(kitFiles)('selects tc-design when %s changes', (file) => {
    expect(project.targets.test?.inputs).toContain(`{workspaceRoot}/${kit}/${file}`);
  });
});
