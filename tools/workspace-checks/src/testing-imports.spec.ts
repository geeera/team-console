import { workspaceRoot } from '@nx/devkit';
import { ESLint } from 'eslint';
import { join } from 'node:path';

/**
 * #1297: production code never imports a test-only entry point (`…/testing` aliases or relative `testing` modules);
 * specs, e2e, stories, `src/testing/**` and the api's fake Workers may. Lints in-memory probes with each project's
 * real ESLint config, so the projects that set `no-restricted-imports` themselves (hooks, runner) are covered too.
 */
async function lintProbe(projectRoot: string, file: string, specifier: string): Promise<string[]> {
  const eslint = new ESLint({
    cwd: workspaceRoot,
    overrideConfigFile: join(workspaceRoot, projectRoot, 'eslint.config.mjs'),
  });
  const [result] = await eslint.lintText(`export { x } from '${specifier}';\n`, {
    filePath: join(workspaceRoot, projectRoot, file),
  });
  return (result?.messages ?? [])
    .filter((message) => message.ruleId === 'no-restricted-imports')
    .map((message) => message.message)
    .filter((message) => message.includes('#1297'));
}

describe('test-only entry points stay out of production code (#1297)', () => {
  it.each([
    ['libs/console/features/team-config', 'src/lib/probe.ts', '@console/shared/ui/testing'],
    ['libs/console/features/team-config', 'src/lib/probe.ts', '@console/entities/team-config/testing'],
    ['apps/api', 'src/probe.ts', '@worker/github/testing'],
    ['apps/api', 'src/probe.ts', '@worker/routines/testing'],
    ['apps/hooks', 'src/probe.ts', '@worker/push/testing'],
    ['apps/runner', 'src/probe.ts', './testing/probe'],
    ['libs/worker/push', 'src/lib/probe.ts', '../testing'],
    ['libs/console/shared/ui', 'src/lib/probe.ts', '@angular/core/testing'],
  ])('refuses %s/%s importing %s', async (projectRoot, file, specifier) => {
    await expect(lintProbe(projectRoot, file, specifier)).resolves.toHaveLength(1);
  });

  it.each([
    ['libs/console/shared/ui', 'src/tokens/probe.spec.ts', '../testing'],
    ['libs/console/features/team-config', 'src/lib/testing.ts', '@console/entities/team-config/testing'],
    ['libs/worker/github', 'src/testing/probe.ts', './fake-github-oauth'],
    ['apps/api', 'src/testing/probe.ts', '@worker/github/testing'],
    ['apps/api', 'fake-push/worker.ts', '@worker/push/testing'],
    ['apps/hooks', 'src/testing/probe.ts', '@worker/push/testing'],
    ['apps/console-e2e', 'src/support/probe.ts', '@console/shared/ui/testing'],
  ])('lets test code %s/%s import %s', async (projectRoot, file, specifier) => {
    await expect(lintProbe(projectRoot, file, specifier)).resolves.toEqual([]);
  });

  it('does not refuse an ordinary package whose name merely contains "testing"', async () => {
    await expect(
      lintProbe('libs/console/shared/ui', 'src/lib/probe.ts', '@testing-library/angular'),
    ).resolves.toEqual([]);
  });
});
