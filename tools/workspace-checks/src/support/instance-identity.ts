/**
 * #106: nothing outside tests, fixtures and this instance's own configuration names the original owner. A copy of
 * the console sets its owner, repository and app names in configuration (owner checklist, «Своя копия консоли»);
 * a literal anywhere else would keep pointing that copy at this instance. The check is a pure function over
 * `git grep` hits so its spec can feed it a synthetic violation.
 */

/** This instance's owner login. The repository (`<login>/team-console`) and the workers.dev hosts contain it. */
export const INSTANCE_OWNER_LOGIN = 'geeera';

export interface IdentityHit {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

export interface IdentityAllowance {
  /** A repo-relative path, or a pattern for a whole class of files (tests, fixtures, docs). */
  readonly path: string | RegExp;
  /** When set, only lines containing this text are allowed in that path; any other mention still fails. */
  readonly text?: string;
  readonly reason: string;
}

const TESTS_AND_FIXTURES = 'tests, stories and fixtures describe this instance on purpose';
const CONFIG = "this instance's configuration: the values a copy replaces (owner checklist)";
const TRUST_ANCHOR =
  'runner release trust anchor: names the official publisher on purpose, so editing instance config cannot ' +
  'repoint which release is trusted (ADR 0008 decision 10, threat model C11, runner-release-identity.spec.ts)';
const LOCAL_MOCK =
  "the mock GitHub's fixture owner (MOCK_OWNER_ACCOUNT) for local mock mode, not this instance's real owner";

export const IDENTITY_ALLOWLIST: readonly IdentityAllowance[] = [
  {
    path: 'tools/workspace-checks/src/support/instance-identity.ts',
    text: `INSTANCE_OWNER_LOGIN = '${INSTANCE_OWNER_LOGIN}'`,
    reason: 'the one place the check spells what it looks for',
  },
  { path: /\.(spec|test|stories|e2e)\.[cm]?[jt]s$/, reason: TESTS_AND_FIXTURES },
  { path: /\.stub-test\.sh$/, reason: TESTS_AND_FIXTURES },
  { path: /(^|\/)(fixtures|testing)\//, reason: TESTS_AND_FIXTURES },
  { path: /^apps\/console-e2e\//, reason: TESTS_AND_FIXTURES },
  { path: /\.story-kit\.ts$/, reason: TESTS_AND_FIXTURES },
  { path: 'apps/api/vitest.config.mts', reason: TESTS_AND_FIXTURES },
  {
    path: 'libs/worker/github/src/lib/mock.ts',
    text: `login: '${INSTANCE_OWNER_LOGIN}'`,
    reason: LOCAL_MOCK,
  },
  { path: 'apps/api/project.json', text: `OWNER_GITHUB_LOGIN:${INSTANCE_OWNER_LOGIN}`, reason: LOCAL_MOCK },
  { path: 'Dockerfile', text: `OWNER_GITHUB_LOGIN:${INSTANCE_OWNER_LOGIN}`, reason: LOCAL_MOCK },
  { path: /^docs\//, reason: 'records and designs: history, not code' },
  { path: /^\.claude\//, reason: 'the vendored product-team plugin, updated from upstream' },
  { path: /^\.product-team\//, reason: `${CONFIG} — project.yml's \`repo:\` and the owner checklist` },
  { path: /(^|\/)CHANGELOG[^/]*\.md$/, reason: 'release history: what shipped, not code' },
  { path: 'CLAUDE.md', reason: 'agent notes that describe this instance' },
  { path: 'apps/api/wrangler.jsonc', reason: CONFIG },
  { path: 'apps/hooks/wrangler.jsonc', reason: CONFIG },
  {
    path: 'libs/shared/environment/src/lib/manifest.generated.ts',
    reason: 'generated from .product-team/environment-manifest.yml',
  },
  {
    path: 'apps/runner/src/config/console-origins.ts',
    text: `.${INSTANCE_OWNER_LOGIN}.workers.dev`,
    reason:
      "the runner's built-in console origins (threat model C4), kept equal to wrangler.jsonc by console-origins.spec.ts",
  },
  {
    path: 'libs/shared/contracts/src/lib/runner-release.ts',
    text: `= '${INSTANCE_OWNER_LOGIN}/team-console';`,
    reason: TRUST_ANCHOR,
  },
  {
    path: 'tools/deploy-guard/check-runner-release.js',
    text: `= '${INSTANCE_OWNER_LOGIN}/team-console';`,
    reason: TRUST_ANCHOR,
  },
  {
    path: 'libs/shared/contracts/src/lib/runner-linux.ts',
    text: `ghcr.io/${INSTANCE_OWNER_LOGIN}/team-console-runner`,
    reason: TRUST_ANCHOR,
  },
  {
    path: '.github/workflows/release-runner.yml',
    text: `ghcr.io/${INSTANCE_OWNER_LOGIN}/team-console-runner`,
    reason: TRUST_ANCHOR,
  },
  { path: 'apps/runner/templates/team-console-runner.yml', reason: TRUST_ANCHOR },
  {
    path: 'libs/shared/actions-workflow/src/lib/template.generated.ts',
    reason: `generated from apps/runner/templates/team-console-runner.yml; ${TRUST_ANCHOR}`,
  },
];

const pathMatches = (allowance: IdentityAllowance, path: string): boolean =>
  typeof allowance.path === 'string' ? allowance.path === path : allowance.path.test(path);

export const isAllowedIdentityHit = (hit: IdentityHit, allowlist: readonly IdentityAllowance[]): boolean =>
  allowlist.some(
    (allowance) =>
      pathMatches(allowance, hit.path) && (allowance.text === undefined || hit.text.includes(allowance.text)),
  );

/** The hits no allowance covers, as `path:line: text` for a readable failure. */
export const findIdentityViolations = (
  hits: readonly IdentityHit[],
  allowlist: readonly IdentityAllowance[] = IDENTITY_ALLOWLIST,
): string[] =>
  hits
    .filter((hit) => !isAllowedIdentityHit(hit, allowlist))
    .map((hit) => `${hit.path}:${hit.line}: ${hit.text.trim()}`);

// `git grep -n -z`: path, line number and text separated by NUL, so a path is never split on a colon or quoted.
const GREP_LINE = /^([^\0]+)\0(\d+)\0(.*)$/;

/**
 * Parses `git grep -n -z` output. A line that does not have that shape throws: a check that silently drops what it
 * cannot read would pass on exactly the input it never looked at.
 */
export function parseGitGrep(output: string): IdentityHit[] {
  return output
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [, path, lineNumber, text] = GREP_LINE.exec(line) ?? [];
      if (path === undefined || lineNumber === undefined || text === undefined) {
        throw new Error(`unexpected git grep line: ${line}`);
      }
      return { path, line: Number(lineNumber), text };
    });
}
