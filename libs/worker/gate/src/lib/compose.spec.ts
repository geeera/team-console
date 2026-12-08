import type { TeamGates } from '@shared/contracts';
import { composeGate, type GateInput } from './compose';

// The console's own inputs on top of the golden port (pr-gate.json pins the rest).

const GATES: TeamGates = { qa: 'always', reviewer: 'code', code_paths: ['apps/**'], max_rework_rounds: 1 };
const APPROVED = { verdict: 'APPROVED', current: true, at: '2026-12-02T10:00:00Z' } as const;

function input(overrides: Partial<GateInput> = {}): GateInput {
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
    const report = composeGate(input({ blockers: ['fork head'], ci: { state: 'pending' } }));
    expect(report.passed).toBe(false);
    expect(report.missing).toEqual(['CI: pending', 'fork head']);
  });
});
