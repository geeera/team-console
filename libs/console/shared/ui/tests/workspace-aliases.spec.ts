import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { workspaceAliasesOf } from '../.storybook/workspace-aliases';

// Same depth under the workspace root as `.storybook/main.ts` (both directly inside `libs/console/shared/ui`).
const WORKSPACE_ROOT = resolve(import.meta.dirname, '../../../../..');

describe('workspaceAliasesOf', () => {
  it('resolves a /testing subpath to its own target, not under the parent alias', () => {
    const aliases = workspaceAliasesOf(WORKSPACE_ROOT);

    expect(aliases['@console/shared/ui/testing']).toBe(
      resolve(WORKSPACE_ROOT, './libs/console/shared/ui/src/testing/index.ts'),
    );
    expect(aliases['@console/entities/team-config/testing']).toBe(
      resolve(WORKSPACE_ROOT, './libs/console/entities/team-config/src/testing/index.ts'),
    );
  });

  it('still resolves the parent alias itself', () => {
    const aliases = workspaceAliasesOf(WORKSPACE_ROOT);

    expect(aliases['@console/shared/ui']).toBe(
      resolve(WORKSPACE_ROOT, './libs/console/shared/ui/src/index.ts'),
    );
    expect(aliases['@console/entities/team-config']).toBe(
      resolve(WORKSPACE_ROOT, './libs/console/entities/team-config/src/index.ts'),
    );
  });

  it('orders a /testing subpath before its parent, so Vite matches it first', () => {
    const aliases = workspaceAliasesOf(WORKSPACE_ROOT);
    const keys = Object.keys(aliases);

    expect(keys.indexOf('@console/shared/ui/testing')).toBeLessThan(keys.indexOf('@console/shared/ui'));
    expect(keys.indexOf('@console/entities/team-config/testing')).toBeLessThan(
      keys.indexOf('@console/entities/team-config'),
    );
  });

  it('throws on a tsconfig.base.json without a usable compilerOptions.paths map', () => {
    const root = mkdtempSync(join(tmpdir(), 'workspace-aliases-'));
    try {
      writeFileSync(join(root, 'tsconfig.base.json'), JSON.stringify({ compilerOptions: {} }));

      expect(() => workspaceAliasesOf(root)).toThrow(/compilerOptions\.paths/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
