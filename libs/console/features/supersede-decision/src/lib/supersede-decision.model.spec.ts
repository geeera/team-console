import { HttpErrorResponse } from '@angular/common/http';
import { decisionEntryFixture } from '@console/entities/decision-log';
import { PROBLEM_TYPE_PREFIX } from '@shared/contracts';
import {
  candidateCount,
  canMarkSuperseded,
  replacementWordsOf,
  isRetryable,
  matchingCandidates,
  supersedeCandidatesOf,
  supersedeFailureOf,
  truncateWords,
} from './supersede-decision.model';

const problem = (status: number, slug: string, extensions: Record<string, unknown> = {}) =>
  new HttpErrorResponse({
    status,
    error: { type: `${PROBLEM_TYPE_PREFIX}${slug}`, title: 'x', status, ...extensions },
  });

describe('supersedeCandidatesOf', () => {
  const decision = decisionEntryFixture({ id: 5, decidedAt: '2026-12-05T10:00:00.000Z' });
  const at = (id: number, decidedAt: string, extra: Parameters<typeof decisionEntryFixture>[0] = {}) =>
    decisionEntryFixture({ id, decidedAt, ...extra });

  it('keeps later decisions of the project, the same task’s first group, never the entry itself', () => {
    const sameTask = at(9, '2026-12-09T10:00:00.000Z');
    const otherTask = at(8, '2026-12-08T10:00:00.000Z', {
      item: { ...decision.item, number: decision.item.number + 1 },
    });
    const otherProject = at(7, '2026-12-07T10:00:00.000Z', {
      project: { slug: 'other', displayName: 'Other' },
    });
    const earlier = at(4, '2026-12-04T10:00:00.000Z');
    const sameInstant = at(6, decision.decidedAt);
    const candidates = supersedeCandidatesOf(decision, [
      sameTask,
      otherTask,
      otherProject,
      decision,
      sameInstant,
      earlier,
    ]);
    expect(candidates.sameItem.map((entry) => entry.id)).toEqual([9]);
    expect(candidates.others.map((entry) => entry.id)).toEqual([8]);
    expect(candidateCount(candidates)).toBe(2);
  });

  it('narrows by every searched word over title, task, words and text', () => {
    const one = at(9, '2026-12-09T10:00:00.000Z', { ownerSaid: 'Переходим на R2' });
    const two = at(8, '2026-12-08T10:00:00.000Z', { ownerSaid: 'Оставляем D1' });
    const candidates = supersedeCandidatesOf(decision, [one, two]);
    expect(matchingCandidates(candidates, 'r2').sameItem.map((entry) => entry.id)).toEqual([9]);
    expect(matchingCandidates(candidates, '  ')).toBe(candidates);
    expect(candidateCount(matchingCandidates(candidates, 'r2 kafka'))).toBe(0);
  });
});

describe('canMarkSuperseded', () => {
  const owned = { id: 'acc-1', slug: 'one', name: 'One', role: 'owner' } as const;
  const joined = { id: 'acc-2', slug: 'two', name: 'Two', role: 'member' } as const;

  it('waits for the memberships: none loaded yet, no action', () => {
    expect(canMarkSuperseded('acc-1', [])).toBe(false);
  });

  it('shows the action to the owner of the entry’s own account', () => {
    expect(canMarkSuperseded('acc-1', [owned, joined])).toBe(true);
  });

  it('hides it from a member of the entry’s account, even when they own another', () => {
    expect(canMarkSuperseded('acc-2', [owned, joined])).toBe(false);
  });

  it('hides it when the entry’s project is not in the caller’s active projects (no account known)', () => {
    expect(canMarkSuperseded(undefined, [owned])).toBe(false);
  });

  it('hides it on an account the caller does not belong to', () => {
    expect(canMarkSuperseded('acc-9', [owned, joined])).toBe(false);
  });
});

describe('replacementWordsOf', () => {
  it('gives the words on one line, and nothing for empty words', () => {
    expect(replacementWordsOf({ ownerSaid: ' Переходим\n на  R2 ' })).toBe('Переходим на R2');
    expect(replacementWordsOf({ ownerSaid: '   ' })).toBeNull();
  });

  it('cuts long words at 80 characters with «…»', () => {
    expect(replacementWordsOf({ ownerSaid: 'я'.repeat(81) })).toBe(`${'я'.repeat(80)}…`);
    expect(replacementWordsOf({ ownerSaid: 'я'.repeat(80) })).toBe('я'.repeat(80));
  });
});

describe('truncateWords', () => {
  it('counts code points and never splits a surrogate pair', () => {
    expect(truncateWords('😀😀😀', 3)).toBe('😀😀😀');
    expect(truncateWords('😀😀😀', 2)).toBe('😀😀…');
  });
});

describe('supersedeFailureOf', () => {
  it('reads the replacement a 409 names', () => {
    expect(
      supersedeFailureOf(
        problem(409, 'decision-link-exists', {
          supersededBy: 12,
          supersededByDecidedAt: '2026-12-09T10:00:00.000Z',
        }),
      ),
    ).toEqual({ kind: 'exists', replacement: { id: 12, decidedAt: '2026-12-09T10:00:00.000Z' } });
  });

  it('drops a malformed replacement instead of linking to it', () => {
    expect(
      supersedeFailureOf(problem(409, 'decision-link-exists', { supersededBy: '12' })).replacement,
    ).toBeNull();
    expect(
      supersedeFailureOf(
        problem(409, 'decision-link-exists', { supersededBy: 12, supersededByDecidedAt: 'soon' }),
      ).replacement,
    ).toBeNull();
  });

  it.each([
    [problem(422, 'decision-link-invalid'), 'not-later'],
    [problem(422, 'query-invalid'), 'error'],
    [problem(403, 'account-owner-only'), 'forbidden'],
    [problem(404, 'decision-not-found'), 'not-found'],
    [new HttpErrorResponse({ status: 0 }), 'offline'],
    [problem(409, 'decision-link-unattributed'), 'error'],
  ])('classifies %#', (error, kind) => {
    expect(supersedeFailureOf(error).kind).toBe(kind);
  });

  it('offers «Повторить» only when the outcome is unknown', () => {
    expect(isRetryable({ kind: 'offline', replacement: null })).toBe(true);
    expect(isRetryable({ kind: 'error', replacement: null })).toBe(true);
    expect(isRetryable({ kind: 'exists', replacement: null })).toBe(false);
    expect(isRetryable({ kind: 'not-later', replacement: null })).toBe(false);
  });
});
