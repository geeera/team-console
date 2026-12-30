import type { GateDto, GateSourceStatusDto, PullRequestDto } from '@shared/contracts';
import {
  gateAnswerOf,
  githubPullRequestUrlOf,
  isGateDto,
  isGateSourceStatusDto,
  isPullRequestDto,
  isVerdictListDto,
} from './gate.guards';
import { verdictFixture, verdictListFixture } from './gate.fixture';

describe('the gate-source status (#1106)', () => {
  const status = (over: Partial<GateSourceStatusDto> = {}): GateSourceStatusDto => ({
    gateSource: 'github',
    readiness: { ready: true, runners: [{ kind: 'actions', id: null, name: null, missingRoles: [] }] },
    shadow: { since: '2026-11-20T10:00:00.000Z', mergedPrs: 12, days: 9, lastMismatch: null, met: true },
    evidence: {
      rehearsal: { projectSlug: 'sandbox', at: '2026-12-01T10:00:00.000Z' },
      confirmedMerges: 3,
      hasSecurityMerge: true,
      hasSentBackMerge: false,
      met: false,
    },
    ...over,
  });

  it('accepts a status and refuses a runner without a name or with an unknown role', () => {
    expect(isGateSourceStatusDto(status())).toBe(true);
    expect(
      isGateSourceStatusDto(
        status({
          readiness: { ready: false, runners: [{ kind: 'runner', id: 'r1', name: null, missingRoles: [] }] },
        }),
      ),
    ).toBe(false);
    expect(
      isGateSourceStatusDto({
        ...status(),
        readiness: {
          ready: false,
          runners: [{ kind: 'runner', id: 'r1', name: 'a', missingRoles: ['dev'] }],
        },
      }),
    ).toBe(false);
  });

  it('refuses evidence with a count or a rehearsal it cannot show (#1567)', () => {
    const { evidence } = status();
    for (const over of [
      { confirmedMerges: -1 },
      { rehearsal: { projectSlug: 'sandbox', at: 'x' } },
      { met: 1 },
    ]) {
      expect(isGateSourceStatusDto({ ...status(), evidence: { ...evidence, ...over } })).toBe(false);
    }
    expect(isGateSourceStatusDto({ ...status(), evidence: { ...evidence, rehearsal: null } })).toBe(true);
  });

  it('refuses a mismatch whose keys are not short key names', () => {
    const shadow = (keys: unknown): unknown => ({
      ...status().shadow,
      met: false,
      lastMismatch: { pr: 3, at: '2026-11-20T10:00:00.000Z', keys },
    });
    expect(isGateSourceStatusDto({ ...status(), shadow: shadow(['verdicts']) })).toBe(true);
    expect(isGateSourceStatusDto({ ...status(), shadow: shadow(['<b>x</b>']) })).toBe(false);
  });
});

describe('isGateDto', () => {
  const gate: GateDto = {
    passed: false,
    required: ['QA', 'REVIEW'],
    verdicts: { QA: { verdict: 'APPROVED', current: true, at: '2026-12-02T10:00:00.000Z' } },
    missing: ['REVIEW'],
    why: {
      QA: { required: true, why: 'code changed' },
      REVIEW: { required: true, why: 'code changed' },
      SECURITY: { required: false, why: 'no security path' },
    },
    policy: null,
    ci: { state: 'pass' },
    base: 'dev',
    head_sha: 'c'.repeat(40),
    security_reasons: [],
    source: 'console',
    gate_source: 'github',
    mergeable: 'unknown',
    draft: false,
    judged_at: '2026-12-02T10:00:00.000Z',
    base_sha: null,
    missing_codes: ['review-none'],
    security_codes: [],
    merge_blockers: ['off'],
  };

  it('accepts the route’s answer, a refused judgement (why null) included', () => {
    expect(isGateDto(gate)).toBe(true);
    expect(isGateDto({ ...gate, why: null })).toBe(true);
    expect(isGateDto({ ...gate, source: 'github' })).toBe(true);
  });

  it('accepts the codes of verdicts that cannot be checked as posted (#1556): the card shows `missing` as sent', () => {
    expect(
      isGateDto({
        ...gate,
        source: 'github',
        verdicts: {},
        missing: ['QA: no verdict that can be checked as posted (…): post a new one', 'REVIEW: …'],
        missing_codes: ['qa-unchecked', 'review-history-unread'],
      }),
    ).toBe(true);
  });

  it('refuses an unknown role, verdict or CI state', () => {
    expect(isGateDto({ ...gate, required: ['DEV'] })).toBe(false);
    expect(isGateDto({ ...gate, verdicts: { QA: { verdict: 'MAYBE', current: true, at: null } } })).toBe(
      false,
    );
    expect(isGateDto({ ...gate, ci: { state: 'green' } })).toBe(false);
    expect(isGateDto({ ...gate, source: '<b>x</b>' })).toBe(false);
    expect(isGateDto({ ...gate, source: 7 })).toBe(false);
  });

  it('refuses an older answer without the #1556 fields, or with them malformed', () => {
    const { mergeable: _mergeable, ...noMergeable } = gate;
    expect(isGateDto(noMergeable)).toBe(false);
    const { judged_at: _judgedAt, missing_codes: _codes, ...older } = gate;
    expect(isGateDto(older)).toBe(false);
    expect(isGateDto({ ...gate, mergeable: 1 })).toBe(false);
    expect(isGateDto({ ...gate, draft: 'no' })).toBe(false);
    expect(isGateDto({ ...gate, judged_at: 'yesterday' })).toBe(false);
    expect(isGateDto({ ...gate, base_sha: 'abc' })).toBe(false);
    expect(isGateDto({ ...gate, base_sha: 'd'.repeat(40) })).toBe(true);
    expect(isGateDto({ ...gate, merge_blockers: [1] })).toBe(false);
  });

  it('refuses codes that cannot be matched to their reasons one by one', () => {
    expect(isGateDto({ ...gate, missing_codes: [] })).toBe(false);
    expect(isGateDto({ ...gate, missing_codes: ['review-none', 'qa-none'] })).toBe(false);
    expect(isGateDto({ ...gate, missing_codes: [7] })).toBe(false);
    expect(isGateDto({ ...gate, security_codes: ['sensitive-path'] })).toBe(false);
  });

  it('reads an answer from a newer API where that is safe: extra keys, an unknown judge or mergeability', () => {
    const newer = {
      ...gate,
      source: 'gitlab',
      mergeable: 'blocked',
      reviewers_seen: 3,
      merge_queue: { on: true },
    };
    expect(isGateDto(newer)).toBe(true);
    if (!isGateDto(newer)) {
      return;
    }
    const answer = gateAnswerOf(newer);
    expect(answer.source).toBe('unknown');
    expect(answer.mergeable).toBe('unrecognized');
    expect(gateAnswerOf({ ...newer, source: 'github', mergeable: 'unknown' })).toMatchObject({
      source: 'github',
      mergeable: 'unknown',
    });
  });

  it('lets a code a newer API added through, read as unknown', () => {
    const newer = {
      ...gate,
      missing: ['REVIEW', 'something new'],
      missing_codes: ['review-none', 'review-stale-bot'],
      security_reasons: ['x'],
      security_codes: ['new-path-rule'],
      merge_blockers: ['off', 'quota'],
    };
    expect(isGateDto(newer)).toBe(true);
    if (!isGateDto(newer)) {
      return;
    }
    const answer = gateAnswerOf(newer);
    expect(answer.missing_codes).toEqual(['review-none', 'unknown']);
    expect(answer.security_codes).toEqual(['unknown']);
    expect(answer.merge_blockers).toEqual(['off', 'unknown']);
  });
});

const PR: PullRequestDto = {
  number: 7,
  title: 'Gate view',
  state: 'open',
  draft: false,
  headRef: 'feature/tc-1-gate',
  headSha: 'c'.repeat(40),
  baseRef: 'dev',
  author: 'octo',
  url: 'https://github.com/acme/app/pull/7',
  ci: 'success',
  ciStale: false,
  updatedAt: '2026-12-02T10:00:00.000Z',
  syncedAt: '2026-12-02T10:00:00.000Z',
};

describe('isPullRequestDto', () => {
  it('accepts the route’s answer', () => {
    expect(isPullRequestDto(PR)).toBe(true);
    expect(isPullRequestDto({ ...PR, author: null })).toBe(true);
  });

  it('refuses an unknown state or CI, a short head or a missing title', () => {
    expect(isPullRequestDto({ ...PR, state: 'draft' })).toBe(false);
    expect(isPullRequestDto({ ...PR, ci: 'green' })).toBe(false);
    expect(isPullRequestDto({ ...PR, headSha: 'abc' })).toBe(false);
    const { title: _title, ...untitled } = PR;
    expect(isPullRequestDto(untitled)).toBe(false);
    expect(isPullRequestDto(null)).toBe(false);
  });
});

describe('githubPullRequestUrlOf', () => {
  it('builds the page from the repository and the number alone', () => {
    expect(githubPullRequestUrlOf('geeera/team-console', 4)).toBe(
      'https://github.com/geeera/team-console/pull/4',
    );
  });

  it('builds nothing from a repository that is not one, or a number that is not a PR’s', () => {
    expect(githubPullRequestUrlOf('evil.com/x?y', 4)).toBeNull();
    expect(githubPullRequestUrlOf('a/b/c', 4)).toBeNull();
    expect(githubPullRequestUrlOf('a/b', 0)).toBeNull();
    expect(githubPullRequestUrlOf('../x', 4)).toBeNull();
    expect(githubPullRequestUrlOf('a/.', 4)).toBeNull();
    expect(githubPullRequestUrlOf(null, 4)).toBeNull();
  });
});

describe('isVerdictListDto', () => {
  it('accepts the list with or without a shadow compare, and refuses a compare with markup in its keys', () => {
    expect(isVerdictListDto(verdictListFixture())).toBe(true);
    const shadow = { agree: false, keys: ['verdicts'], at: '2026-12-02T10:00:00.000Z' };
    expect(isVerdictListDto(verdictListFixture({ shadow }))).toBe(true);
    expect(isVerdictListDto({ ...verdictListFixture(), shadow: { ...shadow, keys: ['<i>'] } })).toBe(false);
    expect(isVerdictListDto({ ...verdictListFixture(), headSha: 'abc' })).toBe(false);
    const { current: _current, ...unjudged } = verdictFixture();
    expect(isVerdictListDto({ ...verdictListFixture(), verdicts: [unjudged] })).toBe(false);
  });
});
