import {
  githubGatePolicy,
  judgeGitHubGate,
  type GitHubGateFacts,
  type GitHubGatePolicy,
} from './github-gate';
import {
  NO_GRAPHQL,
  githubLinkedItems,
  type GitHubLinkReads,
  type GitHubRead,
  type IssueCommentFact,
  type IssueEventFact,
  type IssueFact,
  type LinkPullRequest,
  type LinkRecorder,
} from './github-links';
import { countedReviewers, githubVerdicts, type GitHubReviewFact } from './github-reviews';
import { NOTHING_TO_SCREEN } from './review-history';

// #1556 S1.2–S1.6 one rule at a time; golden-github.spec.ts runs whole gates against the plugin's own `pr gate`.

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const BOT = 'acme-review[bot]';
const TEAM = 'acme-team[bot]';
const CONFIG = `team:\n  reviewer_logins: [${BOT}]\n`;
const NONE = { author: 'dev-person', consoleBot: 'team-console-test[bot]', recorder: TEAM };

let reviewId = 0;
function review(body: string, extra: Partial<GitHubReviewFact> = {}): GitHubReviewFact {
  reviewId += 1;
  return {
    id: reviewId,
    body,
    commit_id: HEAD,
    submitted_at: '2026-12-20T10:00:00Z',
    state: 'COMMENTED',
    user: { login: BOT, type: 'Bot' },
    ...extra,
  };
}

function policyOf(config = CONFIG): GitHubGatePolicy {
  const read = githubGatePolicy(config, NONE);
  if (!read.ok) {
    throw new Error(read.judgement.report.missing.join('; '));
  }
  return read.policy;
}

function facts(overrides: Partial<GitHubGateFacts> = {}): GitHubGateFacts {
  return {
    number: 7,
    base: 'dev',
    headSha: HEAD,
    config: CONFIG,
    paths: ['docs/a.md'],
    labels: [],
    unknownReasons: [],
    reviews: { ok: true, value: [review('QA: APPROVED'), review('REVIEW: APPROVED')] },
    reviewScreen: NOTHING_TO_SCREEN,
    ci: { state: 'pass', failing: [], pending: [], passing: ['build'] },
    ...overrides,
  };
}

describe('the policy at the base commit (S1.2)', () => {
  it('refuses a project whose project.yml says tracker: console', () => {
    const read = githubGatePolicy(`tracker: console\n${CONFIG}`, NONE);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.judgement.missingCodes).toEqual(['refused-tracker-console']);
      expect(read.judgement.report.passed).toBe(false);
    }
  });

  it.each([
    ['an unreadable tracker', `tracker: jira\n${CONFIG}`],
    ['a second tracker key', `tracker: github\ntracker: github\n${CONFIG}`],
    ['an unreadable review block', `review:\n  qa: sometimes\n${CONFIG}`],
    ['an unreadable reviewer list', 'team:\n  reviewer_logins: [not a login]\n'],
    ['an unreadable security_paths', `security_paths: apps/**\n${CONFIG}`],
  ])('refuses %s', (_name, config) => {
    const read = githubGatePolicy(config, NONE);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.judgement.missingCodes).toEqual(['refused-config-unreadable']);
    }
  });

  it('takes the review block of the base, with every key set', () => {
    expect(
      policyOf(`review:\n  qa: never\n  reviewer: code\n  code_paths: [apps/**]\n${CONFIG}`).reviewPolicy,
    ).toEqual({
      configured: true,
      qa: 'never',
      reviewer: 'code',
      code_paths: ['apps/**'],
      max_rework_rounds: 1,
    });
    expect(policyOf().reviewPolicy).toMatchObject({ configured: false, qa: 'always', reviewer: 'always' });
  });
});

describe('counted reviewers (S1.3)', () => {
  it.each([
    ['no list', []],
    ['a human login only', ['geeera']],
    ['the console’s own bot only', ['team-console-test[bot]']],
    ['the PR author only', ['dev-person[bot]']],
  ])('refuses with %s', (_name, configured) => {
    const author = { ...NONE, author: 'dev-person[bot]' };
    const counted = countedReviewers(configured, author);
    expect(counted).toMatchObject({ ok: false, refusal: { code: 'refused-no-reviewers' } });
  });

  it('refuses a list naming the team’s own bot, as the plugin does', () => {
    expect(countedReviewers([BOT, 'ACME-team[bot]'], NONE)).toMatchObject({
      ok: false,
      refusal: { code: 'refused-reviewers-invalid' },
    });
  });

  it('keeps only other apps’ bots', () => {
    expect(countedReviewers(['geeera', BOT, 'team-console-test[bot]', 'GitHub-Actions[bot]'], NONE)).toEqual({
      ok: true,
      logins: [BOT],
    });
  });

  it('never counts an untrusted login, a listed human, or a listed bot login typed User', () => {
    const verdicts = githubVerdicts(
      [
        review('QA: APPROVED', { user: { login: 'someone-else[bot]', type: 'Bot' } }),
        review('QA: APPROVED', { user: { login: 'geeera', type: 'User' } }),
        review('REVIEW: APPROVED', { user: { login: BOT, type: 'User' } }),
      ],
      HEAD,
      [BOT, 'geeera'],
    );
    expect(verdicts).toEqual({});
  });

  it('refuses to run without a counted login', () => {
    expect(() => githubVerdicts([], HEAD, [])).toThrow(RangeError);
  });
});

describe('verdicts (S1.4)', () => {
  it('counts a dismissed newest CHANGES REQUESTED, so an older approval on the same head does not show', () => {
    const verdicts = githubVerdicts(
      [
        review('QA: APPROVED', { submitted_at: '2026-12-20T09:00:00Z', state: 'APPROVED' }),
        review('QA: CHANGES REQUESTED\n1. fix', { submitted_at: '2026-12-20T11:00:00Z', state: 'DISMISSED' }),
      ],
      HEAD,
      [BOT],
    );
    expect(verdicts.QA).toEqual({ verdict: 'CHANGES REQUESTED', current: true, at: '2026-12-20T11:00:00Z' });
  });

  it('counts a dismissed approval as changes requested too, and ignores a dismissed review without a verdict', () => {
    expect(githubVerdicts([review('QA: APPROVED', { state: 'DISMISSED' })], HEAD, [BOT]).QA?.verdict).toBe(
      'CHANGES REQUESTED',
    );
    expect(githubVerdicts([review('Looks fine', { state: 'DISMISSED' })], HEAD, [BOT])).toEqual({});
  });

  it('ignores a pending review', () => {
    expect(
      githubVerdicts([review('QA: APPROVED', { state: 'PENDING', submitted_at: null })], HEAD, [BOT]),
    ).toEqual({});
  });

  it('reports an approval of an older commit as not current', () => {
    const judged = judgeGitHubGate(
      policyOf(),
      facts({
        reviews: {
          ok: true,
          value: [review('QA: APPROVED', { commit_id: OLD }), review('REVIEW: APPROVED')],
        },
      }),
    );
    expect(judged.report.missing).toEqual(['QA: approved an older commit']);
    expect(judged.missingCodes).toEqual(['qa-older']);
  });

  it('orders reviews submitted in the same second by id', () => {
    const at = '2026-12-20T10:00:00Z';
    const verdicts = githubVerdicts(
      [
        { ...review('QA: APPROVED'), id: 900, submitted_at: at },
        { ...review('QA: CHANGES REQUESTED'), id: 100, submitted_at: at },
      ],
      HEAD,
      [BOT],
    );
    expect(verdicts.QA?.verdict).toBe('APPROVED');
  });

  it('refuses when the reviews could not all be read (more than 3 pages, a failed read)', () => {
    const judged = judgeGitHubGate(
      policyOf(),
      facts({ reviews: { ok: false, why: 'more than 300 reviews' } }),
    );
    expect(judged.report.passed).toBe(false);
    expect(judged.missingCodes).toEqual(['refused-reviews-unread']);
  });

  it('passes with both current approvals, green CI and nothing else', () => {
    expect(judgeGitHubGate(policyOf(), facts()).report).toMatchObject({ passed: true, missing: [] });
  });

  it('has no ci-only path: a branch operation without verdicts does not pass', () => {
    const judged = judgeGitHubGate(policyOf(), facts({ base: 'stage', reviews: { ok: true, value: [] } }));
    expect(judged.report.passed).toBe(false);
    expect(judged.missingCodes).toEqual(['qa-none', 'review-none']);
  });

  it('never passes with a blocker such as a draft or a conflict', () => {
    const judged = judgeGitHubGate(
      policyOf(),
      facts({ blockers: [{ code: 'pr-draft', text: 'pull request: draft' }] }),
    );
    expect(judged.report.passed).toBe(false);
    expect(judged.missingCodes).toEqual(['pr-draft']);
  });
});

describe('the links (S1.6)', () => {
  const PR: LinkPullRequest = {
    number: 7,
    title: 'Fix it',
    body: '',
    headRef: 'fix/412-x',
    authorLogin: 'dev',
  };
  const RECORDER: LinkRecorder = { kind: 'known', login: TEAM };
  const AT = '2026-12-20T10:00:00Z';
  const record = (item: number, extra: Partial<IssueCommentFact> = {}): IssueCommentFact => ({
    id: item,
    body: `<!-- product-team:pr-link #${String(item)} -->\nLinked.`,
    created_at: AT,
    updated_at: AT,
    user: { login: TEAM, type: 'Bot' },
    ...extra,
  });
  const ok = <T>(value: T): GitHubRead<T> => ({ ok: true, value });

  function reads(world: {
    readonly comments?: readonly IssueCommentFact[];
    readonly events?: Readonly<Record<number, readonly IssueEventFact[]>>;
    readonly issues?: Readonly<Record<number, IssueFact>>;
  }): GitHubLinkReads & { readonly calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      comments: async (n) => {
        calls.push(`comments ${String(n)}`);
        return ok(world.comments ?? []);
      },
      events: async (n) => {
        calls.push(`events ${String(n)}`);
        return ok(world.events?.[n] ?? []);
      },
      issue: async (n) => {
        calls.push(`issue ${String(n)}`);
        const issue = world.issues?.[n];
        return issue === undefined ? { ok: false, why: 'not-found' } : ok(issue);
      },
    };
  }
  const LIMITS = { linkedIssues: 3, namedIssues: 3 };

  it('takes the labels of a recorded, unedited link', async () => {
    const linked = await githubLinkedItems(
      PR,
      RECORDER,
      reads({ comments: [record(412)], issues: { 412: { labels: [{ name: 'security' }] } } }),
      LIMITS,
    );
    expect(linked).toEqual({ labels: ['security'], reasons: [] });
  });

  it.each([
    [
      'an edited record',
      { comments: [record(412, { updated_at: '2026-12-21T10:00:00Z' })] },
      'links-untrusted',
    ],
    [
      'a deleted comment',
      {
        comments: [record(412)],
        events: { 7: [{ event: 'comment_deleted' }] },
        issues: { 412: { labels: [] } },
      },
      'links-untrusted',
    ],
    [
      'a security label gone from the linked issue',
      {
        comments: [record(412)],
        events: { 412: [{ event: 'labeled', label: { name: 'Security' } }] },
        issues: { 412: { labels: [] } },
      },
      'security-label-removed',
    ],
    ['no record at all', { comments: [] }, 'link-unrecorded'],
    [
      'a record by a user typed User',
      { comments: [record(412, { user: { login: TEAM, type: 'User' } })] },
      'link-unrecorded',
    ],
    [
      'a linked pull request',
      { comments: [record(412)], issues: { 412: { labels: [], pull_request: {} } } },
      'links-untrusted',
    ],
  ])('requires SECURITY for %s', async (_name, world, code) => {
    const linked = await githubLinkedItems(PR, RECORDER, reads(world), LIMITS);
    expect(linked.reasons.map((reason) => reason.code)).toEqual([code]);
  });

  it('requires SECURITY for an issue the body names that no record covers', async () => {
    const linked = await githubLinkedItems(
      { ...PR, body: 'Closes #412, fixes #9' },
      RECORDER,
      reads({ comments: [record(412)], issues: { 412: { labels: [] }, 9: { labels: [] } } }),
      LIMITS,
    );
    expect(linked.reasons).toEqual([
      {
        code: 'link-unrecorded',
        text: 'PR #7 names #9 in its title or body, which no link record covers (pr link-pr 7 --item 9): review required',
      },
    ]);
  });

  it('requires SECURITY for a PR opened by the recorder, and without a recorder, reading nothing', async () => {
    const world = reads({ comments: [record(412)], issues: { 412: { labels: [] } } });
    const own = await githubLinkedItems({ ...PR, authorLogin: TEAM }, RECORDER, world, LIMITS);
    expect(own.reasons.map((reason) => reason.code)).toEqual(['links-untrusted']);
    const none = await githubLinkedItems(PR, { kind: 'none', why: 'no recorder' }, world, LIMITS);
    expect(none.reasons[0]?.text).toBe(
      'the items linked to PR #7 have no trusted source outside a console job: no recorder: review required',
    );
    expect(world.calls).toEqual([]);
  });

  it('says why in REST-only words when a deletion cannot be attributed', async () => {
    const linked = await githubLinkedItems(
      PR,
      RECORDER,
      reads({ comments: [record(412)], events: { 7: [{ event: 'comment_deleted' }] } }),
      LIMITS,
    );
    expect(linked.reasons[0]?.text).toContain(`only GraphQL, which could not be read (${NO_GRAPHQL})`);
  });

  it('requires SECURITY past its caps instead of reading more', async () => {
    const many = [1, 2, 3, 4].map((n) => record(n));
    const world = reads({ comments: many });
    const linked = await githubLinkedItems({ ...PR, headRef: 'fix/1-x' }, RECORDER, world, LIMITS);
    expect(linked.reasons.map((reason) => reason.code)).toEqual(['links-too-many']);
    expect(world.calls.filter((call) => call.startsWith('issue'))).toEqual([]);
  });

  it('fails closed on a read that did not answer', async () => {
    const failing: GitHubLinkReads = {
      comments: async () => ({ ok: false, why: 'unavailable' }),
      events: async () => ok([]),
      issue: async () => ok({ labels: [] }),
    };
    const linked = await githubLinkedItems(PR, RECORDER, failing, LIMITS);
    expect(linked.reasons[0]).toMatchObject({ code: 'links-untrusted' });
    expect(linked.reasons[0]?.text).toContain('its comments could not be read (unavailable)');
  });
});
