import { HttpErrorResponse } from '@angular/common/http';
import { decisionEntryFixture } from '@console/entities/decision-log';
import { PROBLEM_TYPE_PREFIX } from '@shared/contracts';
import {
  candidateCount,
  isRetryable,
  matchingCandidates,
  supersedeCandidatesOf,
  supersedeFailureOf,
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
