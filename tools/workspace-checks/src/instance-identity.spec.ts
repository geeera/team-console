import { workspaceRoot } from '@nx/devkit';
import { execFileSync } from 'node:child_process';
import {
  IDENTITY_ALLOWLIST,
  INSTANCE_OWNER_LOGIN,
  findIdentityViolations,
  parseGitGrep,
  type IdentityHit,
} from './support/instance-identity';

/**
 * #106: the owner's login (and with it `<login>/team-console` and the `<login>.workers.dev` hosts) is named only in
 * tests, fixtures, this instance's configuration and the deliberate trust-anchor pins of support/instance-identity.ts.
 * Anything new elsewhere reads it from configuration (owner-setup: tools/owner-setup/lib/instance.sh).
 */

interface GitGrepFailure {
  readonly status: number | null;
}

const isGitGrepFailure = (error: unknown): error is GitGrepFailure =>
  typeof error === 'object' && error !== null && 'status' in error;

/** Tracked text files only (`-I`): what CI checks out is what a copy of the console gets. */
function grepOwnerLogin(): IdentityHit[] {
  try {
    const output = execFileSync('git', ['grep', '-I', '-n', '-z', '-i', '-w', '-e', INSTANCE_OWNER_LOGIN], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    return parseGitGrep(output);
  } catch (error) {
    // Exit 1 is git grep's "no match"; anything else (no git, not a repository) must fail the check.
    if (isGitGrepFailure(error) && error.status === 1) {
      return [];
    }
    throw error;
  }
}

const hit = (path: string, text: string): IdentityHit => ({ path, line: 1, text });

describe('instance identity literals (#106)', () => {
  it('names the owner only where the allowlist says why', () => {
    expect(findIdentityViolations(grepOwnerLogin())).toEqual([]);
  });

  it('reports a new hard-coded repository in source code', () => {
    expect(
      findIdentityViolations([hit('tools/owner-setup/new-script.sh', 'REPO="geeera/team-console"')]),
    ).toEqual(['tools/owner-setup/new-script.sh:1: REPO="geeera/team-console"']);
  });

  it('allows the same literal in tests and fixtures', () => {
    expect(
      findIdentityViolations([
        hit('apps/api/src/routes/new-route.spec.ts', "repo: 'geeera/team-console'"),
        hit('libs/worker/read-models/fixtures/new.json', '"geeera/team-console"'),
        hit('tools/owner-setup/create-apps.stub-test.sh', 'repo: geeera/team-console'),
      ]),
    ).toEqual([]);
  });

  it('allows a pinned file only the line it pins', () => {
    const pin = 'libs/shared/contracts/src/lib/runner-release.ts';
    expect(
      findIdentityViolations([
        hit(pin, "export const RELEASE_REPOSITORY = 'geeera/team-console';"),
        hit(pin, "export const RELEASE_MIRROR = 'https://geeera.example';"),
      ]),
    ).toEqual([`${pin}:1: export const RELEASE_MIRROR = 'https://geeera.example';`]);
  });

  it('gives every allowance a reason', () => {
    for (const allowance of IDENTITY_ALLOWLIST) {
      expect(allowance.reason.length, String(allowance.path)).toBeGreaterThan(10);
    }
  });

  it('refuses git grep output it cannot parse', () => {
    expect(() => parseGitGrep('no separators here\n')).toThrow('unexpected git grep line');
    expect(parseGitGrep('a/b.ts\u000012\u0000const x = 1;\n')).toEqual([
      { path: 'a/b.ts', line: 12, text: 'const x = 1;' },
    ]);
  });
});
