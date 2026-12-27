import { githubGatePolicy, judgeGitHubGate, type GitHubGateFacts } from './github-gate';
import type { GitHubReviewFact } from './github-reviews';
import {
  NOTHING_TO_SCREEN,
  needsReviewHistory,
  screenReviews,
  uncheckedWhy,
  voidCutoff,
  type ReviewEditFact,
  type ReviewHistory,
  type ReviewScreen,
} from './review-history';

// #1556: a verdict counts only as it was posted, rule by rule as the plugin's tests/test_verdicts_as_posted.py pins
// them; golden-github.spec.ts runs whole gates against the plugin's own `pr gate`.

const BOT = 'acme-review[bot]';
const OTHER = 'outsider';
const HEAD = 'a'.repeat(40);
const AT = '2026-12-25T10:00:00Z';

function row(
  id: number | null,
  body: string,
  at: string | null = AT,
  extra: Partial<GitHubReviewFact> = {},
): GitHubReviewFact {
  return {
    id,
    body,
    commit_id: HEAD,
    submitted_at: at,
    state: 'COMMENTED',
    user: { login: BOT, type: 'Bot' },
    ...extra,
  };
}

function recordOf(review: GitHubReviewFact, edited = false): ReviewEditFact {
  return {
    id: review.id ?? null,
    login: review.user?.login ?? null,
    state: review.state ?? null,
    submittedAt: review.submitted_at ?? null,
    edited,
  };
}

/** The history as GitHub would answer for `rows`: ids in `edited` edited, in `drop` missing, `extra` records too. */
function history(
  rows: readonly GitHubReviewFact[],
  options: {
    readonly edited?: readonly number[];
    readonly drop?: readonly number[];
    readonly extra?: readonly ReviewEditFact[];
  } = {},
): ReviewHistory {
  const edited = new Set(options.edited ?? []);
  const drop = new Set(options.drop ?? []);
  return {
    ok: true,
    value: [
      ...rows.filter((r) => !drop.has(r.id ?? -1)).map((r) => recordOf(r, edited.has(r.id ?? -1))),
      ...(options.extra ?? []),
    ],
  };
}

function screen(
  rows: readonly GitHubReviewFact[],
  options: Parameters<typeof history>[1] = {},
  logins: readonly string[] = [BOT],
): ReviewScreen {
  return screenReviews(rows, history(rows, options), logins);
}

function untrustedIds(result: ReviewScreen): (number | null)[] {
  if (!result.ok) {
    throw new Error(result.why);
  }
  return result.untrusted.map((u) => u.id);
}

const policy = (() => {
  const read = githubGatePolicy(`team:\n  reviewer_logins: [${BOT}]\n`, {
    author: 'dev-person',
    consoleBot: 'team-console-test[bot]',
    recorder: null,
  });
  if (!read.ok) {
    throw new Error('policy');
  }
  return read.policy;
})();

function judge(
  rows: readonly GitHubReviewFact[],
  reviewScreen: ReviewScreen,
  overrides: Partial<GitHubGateFacts> = {},
): ReturnType<typeof judgeGitHubGate> {
  return judgeGitHubGate(policy, {
    number: 7,
    base: 'dev',
    headSha: HEAD,
    config: '',
    paths: ['docs/a.md'],
    labels: [],
    unknownReasons: [],
    reviews: { ok: true, value: rows },
    reviewScreen,
    ci: { state: 'pass', failing: [], pending: [], passing: ['build'] },
    ...overrides,
  });
}

describe('needsReviewHistory', () => {
  it('asks only when a counted login submitted a review', () => {
    expect(needsReviewHistory([], [BOT])).toBe(false);
    expect(
      needsReviewHistory([row(1, 'QA: APPROVED', AT, { user: { login: OTHER, type: 'User' } })], [BOT]),
    ).toBe(false);
    expect(needsReviewHistory([row(2, 'QA: APPROVED', null, { state: 'PENDING' })], [BOT])).toBe(false);
    expect(needsReviewHistory([row(3, 'looks fine', AT, { state: 'DISMISSED' })], [BOT])).toBe(true);
    expect(needsReviewHistory([row(4, 'x', AT, { user: { login: 'ACME-REVIEW[bot]' } })], [BOT])).toBe(true);
  });

  it('never counts everyone', () => {
    expect(() => needsReviewHistory([row(1, 'QA: APPROVED')], [])).toThrow(RangeError);
  });
});

describe('screenReviews', () => {
  it('trusts unedited reviews', () => {
    expect(screen([row(1, 'QA: APPROVED'), row(2, 'REVIEW: APPROVED')])).toEqual({ ok: true, untrusted: [] });
  });

  it('distrusts a review edited since it was posted', () => {
    const result = screen([row(1, 'QA: APPROVED'), row(2, 'REVIEW: APPROVED')], { edited: [2] });
    expect(result).toEqual({
      ok: true,
      untrusted: [{ id: 2, author: BOT, at: AT, reason: 'it was edited after it was posted' }],
    });
  });

  it('distrusts a review without a record, or one the history names another author for', () => {
    const rows = [row(1, 'QA: APPROVED'), row(2, 'REVIEW: APPROVED')];
    expect(untrustedIds(screen(rows, { drop: [1] }))).toEqual([1]);
    const mismatched = { ...recordOf(rows[1] as GitHubReviewFact), login: 'someone' };
    const result = screenReviews(rows, history(rows, { drop: [2], extra: [mismatched] }), [BOT]);
    expect(result.ok && result.untrusted).toEqual([
      { id: 2, author: BOT, at: AT, reason: `GitHub names two authors for it (${BOT}, someone)` },
    ]);
    expect(untrustedIds(screenReviews([row(null, 'QA: APPROVED')], history(rows), [BOT]))).toEqual([null]);
  });

  it('ignores reviews of logins that do not count, edited or without a record', () => {
    const rows = [row(1, 'QA: APPROVED'), row(2, 'QA: CHANGES REQUESTED', AT, { user: { login: OTHER } })];
    expect(screen(rows, { edited: [2] })).toEqual({ ok: true, untrusted: [] });
    expect(screen(rows, { drop: [2] })).toEqual({ ok: true, untrusted: [] });
  });

  it('skips pending reviews and screens dismissed ones', () => {
    const rows = [
      row(1, 'QA: APPROVED', AT, { state: 'PENDING' }),
      row(2, 'QA: APPROVED', AT, { state: 'DISMISSED' }),
    ];
    expect(untrustedIds(screen(rows, { edited: [1, 2] }))).toEqual([2]);
  });

  it('distrusts an edited review only the history lists, when a counted login wrote it', () => {
    const listed = row(1, 'QA: APPROVED');
    const later = row(2, 'REVIEW: APPROVED', '2026-12-25T10:05:00Z');
    const result = screenReviews([listed], history([listed, later], { edited: [2] }), [BOT]);
    expect(result.ok && result.untrusted).toEqual([
      {
        id: null,
        author: BOT,
        at: '2026-12-25T10:05:00Z',
        reason: 'it was edited after it was posted (listed by GraphQL only)',
      },
    ]);
    expect(screenReviews([listed], history([listed, later]), [BOT])).toEqual({ ok: true, untrusted: [] });
    const stranger = row(3, 'QA: APPROVED', AT, { user: { login: OTHER } });
    expect(screenReviews([listed], history([listed, stranger], { edited: [3] }), [BOT])).toEqual({
      ok: true,
      untrusted: [],
    });
    const pending = { ...recordOf(row(4, 'x', null)), state: 'PENDING', edited: true };
    expect(screenReviews([listed], history([listed], { extra: [pending] }), [BOT])).toEqual({
      ok: true,
      untrusted: [],
    });
  });

  it('orders the untrusted reviews by time, then id, one without a time last', () => {
    const rows = [
      row(9, 'a', '2026-12-25T10:01:00Z'),
      row(5, 'b', null),
      row(3, 'c', '2026-12-25T10:01:00Z'),
    ];
    expect(untrustedIds(screen(rows, { edited: [9, 5, 3] }))).toEqual([3, 9, 5]);
  });

  it('is a failure when the history could not be read', () => {
    expect(screenReviews([row(1, 'QA: APPROVED')], { ok: false, why: 'unavailable' }, [BOT])).toEqual({
      ok: false,
      why: 'unavailable',
    });
  });
});

describe('voidCutoff and uncheckedWhy', () => {
  it('is the newest untrusted time, or none', () => {
    expect(voidCutoff([])).toBeNull();
    const result = screen([row(1, 'a', '2026-12-25T10:00:00Z'), row(2, 'b', '2026-12-25T10:03:00Z')], {
      edited: [1, 2],
    });
    expect(result.ok && voidCutoff(result.untrusted)).toBe('2026-12-25T10:03:00Z');
    const timeless = screen([row(1, 'a', null)], { edited: [1] });
    expect(timeless.ok && voidCutoff(timeless.untrusted)).toBe('\uffff');
  });

  it('words the newest one and counts the rest', () => {
    const one = screen([row(3, 'x')], { edited: [3] });
    expect(one.ok && uncheckedWhy(one.untrusted)).toBe(
      `review 3 by ${BOT} at ${AT}: it was edited after it was posted, so no verdict submitted up to it counts`,
    );
    const three = screen([row(1, 'x'), row(2, 'y'), row(3, 'z', null)], { edited: [1, 2], drop: [3] });
    expect(three.ok && uncheckedWhy(three.untrusted)).toBe(
      `review 3 by ${BOT} at an unknown time: GitHub returned no edit record for it, so no verdict ` +
        'submitted up to it counts; 2 more such reviews',
    );
    const only = screenReviews(
      [],
      history([], { extra: [{ id: null, login: BOT, state: 'COMMENTED', submittedAt: AT, edited: true }] }),
      [BOT],
    );
    expect(only.ok && uncheckedWhy(only.untrusted)).toBe(
      `a review by ${BOT} at ${AT}: it was edited after it was posted (listed by GraphQL only), so no verdict ` +
        'submitted up to it counts',
    );
  });
});

describe('a verdict counts only as it was posted (GitHub-tracker judgement)', () => {
  it('voids every role and commit up to and including an untrusted review; a later verdict counts', () => {
    const rows = [
      row(1, 'QA: APPROVED', '2026-12-25T10:00:00Z'),
      row(2, 'SECURITY: APPROVED', '2026-12-25T10:01:00Z'),
      row(3, 'REVIEW: APPROVED', '2026-12-25T10:02:00Z', { commit_id: 'b'.repeat(40) }),
      row(4, 'REVIEW: APPROVED', '2026-12-25T10:03:00Z'),
    ];
    const judged = judge(rows, screen(rows, { edited: [3] }), { paths: ['apps/api/src/auth/login.ts'] });
    expect(judged.report.passed).toBe(false);
    expect(judged.report.verdicts).toEqual({
      REVIEW: { verdict: 'APPROVED', current: true, at: '2026-12-25T10:03:00Z' },
    });
    expect(judged.missingCodes).toEqual(['qa-unchecked', 'security-unchecked']);
    expect(judged.report.missing).toEqual([
      `QA: no verdict that can be checked as posted (review 3 by ${BOT} at 2026-12-25T10:02:00Z: it was edited ` +
        'after it was posted, so no verdict submitted up to it counts): post a new one',
      `SECURITY: no verdict that can be checked as posted (review 3 by ${BOT} at 2026-12-25T10:02:00Z: it was ` +
        'edited after it was posted, so no verdict submitted up to it counts): post a new one',
    ]);
  });

  it('counts verdicts posted again after the edited one', () => {
    const rows = [
      row(1, 'QA: APPROVED', '2026-12-25T10:00:00Z'),
      row(2, 'REVIEW: APPROVED', '2026-12-25T10:01:00Z'),
    ];
    expect(judge(rows, screen(rows, { edited: [2] })).report.verdicts).toEqual({});
    rows.push(
      row(3, 'QA: APPROVED', '2026-12-25T10:02:00Z'),
      row(4, 'REVIEW: APPROVED', '2026-12-25T10:03:00Z'),
    );
    expect(judge(rows, screen(rows, { edited: [2] })).report).toMatchObject({ passed: true, missing: [] });
  });

  it('voids even when the edited text no longer has a verdict line', () => {
    const rows = [
      row(1, 'QA: APPROVED', '2026-12-25T10:00:00Z'),
      row(2, 'looks fine', '2026-12-25T10:01:00Z'),
    ];
    expect(judge(rows, screen(rows, { edited: [2] })).missingCodes).toEqual([
      'qa-unchecked',
      'review-unchecked',
    ]);
  });

  it('does not count a verdict of the same second, whatever the ids', () => {
    const rows = [row(5, 'QA: CHANGES REQUESTED'), row(9, 'QA: APPROVED'), row(10, 'REVIEW: APPROVED')];
    expect(judge(rows, screen(rows, { edited: [5] })).report.verdicts).toEqual({});
  });

  it('voids everything up to an untrusted review without a submission time', () => {
    const rows = [row(1, 'QA: APPROVED', null), row(2, 'QA: APPROVED', '2099-01-01T00:00:00Z')];
    expect(judge(rows, screen(rows, { edited: [1] })).report.verdicts).toEqual({});
  });

  it('blocks nothing for an edited review of a login that does not count', () => {
    const rows = [
      row(1, 'QA: APPROVED'),
      row(2, 'REVIEW: APPROVED'),
      row(3, 'QA: CHANGES REQUESTED', '2026-12-25T11:00:00Z', { user: { login: OTHER, type: 'User' } }),
    ];
    expect(judge(rows, screen(rows, { edited: [3] })).report).toMatchObject({ passed: true, missing: [] });
  });

  it('keeps the stricter rule: a dismissed verdict counts as changes requested', () => {
    const rows = [
      row(1, 'QA: APPROVED', '2026-12-25T10:00:00Z'),
      row(2, 'REVIEW: APPROVED', '2026-12-25T10:00:00Z'),
      row(3, 'REVIEW: APPROVED', '2026-12-25T10:02:00Z', { state: 'DISMISSED' }),
    ];
    expect(judge(rows, screen(rows)).missingCodes).toEqual(['review-changes']);
  });

  it('counts no verdict when the history could not be read, and says so for every required role', () => {
    const rows = [row(1, 'QA: APPROVED'), row(2, 'REVIEW: APPROVED')];
    const judged = judge(rows, { ok: false, why: 'unavailable' });
    expect(judged.report.passed).toBe(false);
    expect(judged.report.verdicts).toEqual({});
    expect(judged.missingCodes).toEqual(['qa-history-unread', 'review-history-unread']);
    expect(judged.report.missing).toEqual(
      ['QA', 'REVIEW'].map(
        (role) =>
          `${role}: no verdict that can be checked as posted (the reviews' edit history could not be read: ` +
          "unavailable): try again, and if it keeps failing run the gate where GitHub's GraphQL API is reachable",
      ),
    );
  });

  it('puts CI and blockers first, then the roles', () => {
    const rows = [row(1, 'QA: APPROVED')];
    const judged = judge(rows, { ok: false, why: 'x'.repeat(300) }, { ci: { state: 'pending' } });
    expect(judged.missingCodes).toEqual(['ci-pending', 'qa-history-unread', 'review-history-unread']);
    expect(judged.report.missing[1]).toContain(`read: ${'x'.repeat(200)}): try again`);
  });

  it('judges as before with nothing to screen', () => {
    const rows = [row(1, 'QA: APPROVED'), row(2, 'REVIEW: APPROVED')];
    expect(judge(rows, NOTHING_TO_SCREEN).report.passed).toBe(true);
  });
});
