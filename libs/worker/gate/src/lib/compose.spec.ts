import type { TeamGates } from '@shared/contracts';
import { composeGate, judgeGate, linkedItemReasons, type GateFacts, type GateInput } from './compose';
import { coded } from './reasons';

// The console's own inputs on top of the golden port (pr-gate.json pins the rest).

const GATES: TeamGates = { qa: 'always', reviewer: 'code', code_paths: ['apps/**'], max_rework_rounds: 1 };
const APPROVED = { verdict: 'APPROVED', current: true, at: '2026-12-02T10:00:00Z' } as const;

function input(overrides: Partial<GateFacts> & { readonly gates?: TeamGates } = {}): GateInput {
  return {
    number: 7,
    base: 'dev',
    headSha: 'abc',
    gates: GATES,
    revision: 3,
    paths: ['docs/a.md'],
    labels: [],
    unknownReasons: [],
    baseProjectYml: '',
    verdicts: { QA: APPROVED },
    ci: { state: 'pass' },
    ...overrides,
  };
}

describe('composeGate, console inputs', () => {
  it('passes a docs-only PR with QA when nothing else blocks', () => {
    expect(composeGate(input())).toMatchObject({ passed: true, required: ['QA'], missing: [] });
  });

  it('takes an unlisted rest of the files for code, so REVIEW is required', () => {
    const report = composeGate(
      input({ unlistedFiles: 'the console reads only the first 100 changed files' }),
    );
    expect(report.required).toEqual(['QA', 'REVIEW']);
    expect(report.why?.REVIEW.why).toContain('the console reads only the first 100 changed files');
    expect(report.passed).toBe(false);
  });

  it('requires REVIEW for an unlisted rest even when no path was listed', () => {
    expect(composeGate(input({ paths: [], unlistedFiles: 'unlisted' })).required).toEqual(['QA', 'REVIEW']);
  });

  it('never passes with a blocker, which follows CI in missing', () => {
    const report = composeGate(
      input({ blockers: [coded('fork-head', 'fork head')], ci: { state: 'pending' } }),
    );
    expect(report.passed).toBe(false);
    expect(report.missing).toEqual(['CI: pending', 'fork head']);
  });
});

describe('judgeGate codes (#1556)', () => {
  it('gives each missing entry and each security reason its code, index for index', () => {
    const judged = judgeGate(
      input({
        paths: ['apps/api/src/auth/login.ts', 'package.json'],
        labels: ['security'],
        unknownReasons: linkedItemReasons(7, 0),
        verdicts: {
          QA: { ...APPROVED, current: false },
          REVIEW: { ...APPROVED, verdict: 'CHANGES REQUESTED' },
        },
        ci: { state: 'fail' },
        blockers: [coded('pr-draft', 'pull request: draft')],
      }),
    );
    expect(judged.report.missing).toEqual([
      'CI: fail',
      'pull request: draft',
      'QA: approved an older commit',
      'REVIEW: changes requested',
      'SECURITY: no verdict',
    ]);
    expect(judged.missingCodes).toEqual([
      'ci-fail',
      'pr-draft',
      'qa-older',
      'review-changes',
      'security-none',
    ]);
    expect(judged.report.security_reasons).toEqual([
      'issue labelled security',
      'sensitive path: apps/api/src/auth/login.ts',
      'dependencies or CI: package.json',
      'PR #7 is linked to no item in the console (pr link-pr 7): review required',
    ]);
    expect(judged.securityCodes).toEqual([
      'security-label',
      'sensitive-path',
      'dependencies-or-ci',
      'no-linked-item',
    ]);
  });

  it.each([
    ['pending', 'ci-pending'],
    ['unknown', 'ci-unknown'],
    ['anything else', 'ci-unknown'],
  ])('codes CI %s as %s', (state, code) => {
    expect(judgeGate(input({ ci: { state } })).missingCodes).toEqual([code]);
  });

  it('clips the codes with the reasons, and codes an unreadable security_paths', () => {
    const judged = judgeGate(
      input({
        paths: Array.from({ length: 12 }, (_, i) => `apps/api/src/auth/${String(i)}.ts`),
        baseProjectYml: 'security_paths: apps/**\n',
      }),
    );
    expect(judged.report.security_reasons).toHaveLength(10);
    expect(judged.securityCodes).toEqual(Array<string>(10).fill('sensitive-path'));
    const unreadable = judgeGate(input({ baseProjectYml: 'security_paths: apps/**\n' }));
    expect(unreadable.securityCodes).toEqual(['security-paths-unreadable']);
  });

  it('codes a refusal alone', () => {
    const judged = judgeGate(input({ gates: { ...GATES, code_paths: ['apps/{a,b}/**'] } }));
    expect(judged.report.passed).toBe(false);
    expect(judged.missingCodes).toEqual(['refused-team-config']);
    expect(judged.report.missing).toHaveLength(1);
  });

  it('judges a review policy from project.yml when one is given instead of gates', () => {
    const judged = judgeGate({
      number: 7,
      base: 'dev',
      headSha: 'abc',
      reviewPolicy: {
        configured: true,
        qa: 'never',
        reviewer: 'always',
        code_paths: [],
        max_rework_rounds: 1,
      },
      paths: ['docs/a.md'],
      labels: [],
      unknownReasons: [],
      baseProjectYml: '',
      verdicts: { REVIEW: APPROVED },
      ci: { state: 'pass' },
    });
    expect(judged.report).toMatchObject({ passed: true, required: ['REVIEW'] });
    expect(judged.report.policy).toEqual({
      configured: true,
      qa: 'never',
      reviewer: 'always',
      code_paths: [],
      max_rework_rounds: 1,
    });
  });
});
