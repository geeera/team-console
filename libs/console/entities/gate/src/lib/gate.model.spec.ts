import { gateFixture, verdictFixture } from './gate.fixture';
import { gateOutcomeOf, requirementRowsOf, shortShaOf, verdictRowsOf } from './gate.model';

describe('gate model', () => {
  it('names the outcome; a gate that refused to judge is never shown as passed', () => {
    expect(gateOutcomeOf(gateFixture({ passed: true }))).toBe('passed');
    expect(gateOutcomeOf(gateFixture())).toBe('blocked');
    expect(gateOutcomeOf(gateFixture({ passed: true, why: null }))).toBe('unjudged');
  });

  it('lists the required roles first, then the rest, in role order', () => {
    const gate = gateFixture({
      why: {
        QA: { required: false, why: 'docs only' },
        REVIEW: { required: true, why: 'code changed' },
        SECURITY: { required: true, why: 'auth/ touched' },
      },
    });
    expect(requirementRowsOf(gate).map((row) => [row.role, row.required])).toEqual([
      ['REVIEW', true],
      ['SECURITY', true],
      ['QA', false],
    ]);
    expect(requirementRowsOf(gateFixture({ why: null }))).toEqual([]);
  });

  it('puts the newest verdict of each role first in role order, the rest after, newest first', () => {
    const newestQa = verdictFixture({ id: 'q2', createdAt: '2026-12-02T12:00:00.000Z' });
    const security = verdictFixture({ id: 's1', role: 'security', createdAt: '2026-12-02T11:00:00.000Z' });
    const olderQa = verdictFixture({ id: 'q1', verdict: 'changes-requested' });
    const rows = verdictRowsOf([newestQa, security, olderQa]);
    expect(rows.latest.map((row) => row.id)).toEqual(['q2', 's1']);
    expect(rows.earlier.map((row) => row.id)).toEqual(['q1']);
  });

  it('shortens a commit to seven characters', () => {
    expect(shortShaOf('0123456789abcdef')).toBe('0123456');
  });
});
