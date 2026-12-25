import golden from '../../fixtures/pr-gate-github.json';
import { summariseChecks, type CheckRunFact, type CheckSuiteFact, type CommitStatusFact } from './checks';
import type { GateCi, JudgedGate } from './compose';
import { githubGatePolicy, judgeGitHubGate } from './github-gate';
import {
  githubLinkedItems,
  type GitHubLinkReads,
  type GitHubRead,
  type IssueCommentFact,
  type IssueEventFact,
  type IssueFact,
  type LinkRecorder,
} from './github-links';
import type { GitHubReviewFact } from './github-reviews';
import { coded, type SecurityReason } from './reasons';
import {
  NOTHING_TO_SCREEN,
  needsReviewHistory,
  screenReviews,
  type ReviewEditFact,
  type ReviewHistory,
  type ReviewScreen,
} from './review-history';

// #1556: the GitHub-tracker judgement against the plugin's own `pr gate` outside a console job, written by
// fixtures/generate_github.py. Each case is fed to the port as the api route reads it: the first page of 100 changed
// files, up to three pages of 100 reviews and of each CI list, then (only when a counted login submitted a review) up
// to three pages of the reviews' edit history. A failure means the port and the plugin disagree: fix
// the port, never the fixture by hand.

/** Where the console is deliberately stricter than the plugin; nothing else may differ. */
const STRICTER: ReadonlySet<string> = new Set([
  // No counted reviewer refuses; the plugin then counts anyone's verdict.
  'empty-reviewer-list',
  // A dismissed review with a verdict line counts as changes requested; the plugin skips it.
  'dismissed-verdict',
  // Only the first 100 changed files are read; the rest is taken for code and SECURITY is required.
  'files-beyond-first-page',
  // More than three pages of reviews refuses, of a CI list is not passed; the plugin reads every page.
  'more-than-three-pages',
  // Only bots count: a listed human, or a listed `[bot]` login GitHub types User, never does; nor does a shared bot (GitHub Actions).
  'reviewer-identity',
  // An unreadable `security_paths` refuses; the plugin requires SECURITY and judges on.
  'security-paths-unreadable',
]);

const CONSOLE_BOT = 'team-console-test[bot]';
const PAGE = 100;
const PAGES = 3;

type Runs<T> = readonly T[] | { readonly runs: readonly (readonly [T, number])[] };

function unrun<T>(values: Runs<T>): T[] {
  return Array.isArray(values)
    ? [...(values as readonly T[])]
    : (values as { runs: readonly (readonly [T, number])[] }).runs.flatMap(([value, times]) =>
        Array<T>(times).fill(value),
      );
}

type Case = (typeof golden.cases)[number];

function readsOf(input: Case['input']): GitHubLinkReads {
  const events = input.events as Readonly<Record<string, readonly IssueEventFact[]>>;
  // The fixture keeps an issue's label names; GitHub (and the plugin's stub) answers `{name}` objects.
  const issues = input.issues as Readonly<
    Record<string, { readonly labels: readonly string[]; readonly pull_request?: unknown }>
  >;
  return {
    comments: async () => ({ ok: true, value: input.comments as readonly IssueCommentFact[] }),
    events: async (n) => ({ ok: true, value: events[String(n)] ?? [] }),
    issue: async (n) => {
      const issue = issues[String(n)];
      if (issue === undefined) {
        return { ok: false, why: 'HTTP 404: Not Found' };
      }
      const labels = issue.labels.map((name) => ({ name }));
      const value: IssueFact =
        'pull_request' in issue ? { labels, pull_request: issue.pull_request } : { labels };
      return { ok: true, value };
    },
  };
}

function ciOf(input: Case['input']): GateCi {
  const runs = unrun(input.ci.runs as Runs<CheckRunFact>);
  const statuses = unrun(input.ci.statuses as Runs<CommitStatusFact>);
  const suites = unrun(input.ci.suites as Runs<CheckSuiteFact>);
  if ([runs, statuses, suites].some((list) => list.length > PAGES * PAGE)) {
    return { state: 'unknown' };
  }
  return summariseChecks(runs, statuses, suites);
}

interface HistoryNode {
  readonly fullDatabaseId: string | null;
  readonly state: string | null;
  readonly submittedAt: string | null;
  readonly author: { readonly __typename: string; readonly login: string } | null;
  readonly lastEditedAt: string | null;
  readonly includesCreatedEdit: boolean | null;
  readonly userContentEdits: { readonly totalCount: number } | null;
}

/** A GraphQL node as `reviewEditOf` of `@worker/vcs-github` narrows it (its own spec pins that mapping). */
function editOf(node: HistoryNode): ReviewEditFact {
  const login = node.author?.login ?? null;
  return {
    id: node.fullDatabaseId === null ? null : Number(node.fullDatabaseId),
    login:
      login !== null && node.author?.__typename === 'Bot' && !login.endsWith('[bot]')
        ? `${login}[bot]`
        : login,
    state: node.state,
    submittedAt: node.submittedAt,
    edited:
      Boolean(node.lastEditedAt) ||
      node.includesCreatedEdit === true ||
      node.userContentEdits?.totalCount !== 0,
  };
}

function historyOf(input: Case['input']): ReviewHistory {
  const answer = input.review_history as { readonly error: string } | { readonly nodes: Runs<HistoryNode> };
  if ('error' in answer) {
    return { ok: false, why: answer.error };
  }
  const nodes = unrun(answer.nodes);
  return nodes.length > PAGES * PAGE
    ? { ok: false, why: `more than ${String(PAGES * PAGE)} reviews` }
    : { ok: true, value: nodes.map(editOf) };
}

async function judged(input: Case['input']): Promise<JudgedGate> {
  const recorder: LinkRecorder =
    input.recorder === null
      ? { kind: 'none', why: input.no_recorder_why ?? '' }
      : { kind: 'known', login: input.recorder };
  const policy = githubGatePolicy(input.config, {
    author: input.author,
    consoleBot: CONSOLE_BOT,
    recorder: input.recorder,
  });
  if (!policy.ok) {
    return policy.judgement;
  }
  const linked = await githubLinkedItems(
    {
      number: input.number,
      title: input.title,
      body: input.body,
      headRef: input.head,
      authorLogin: input.author,
    },
    recorder,
    readsOf(input),
    { linkedIssues: 3, namedIssues: 3 },
  );
  const files = unrun(input.files as Runs<string>);
  const unlistedFiles =
    files.length > PAGE ? `the console reads only the first ${String(PAGE)} changed files` : undefined;
  const fileReasons: SecurityReason[] =
    unlistedFiles === undefined ? [] : [coded('files-unlisted', `${unlistedFiles}: review required`)];
  const reviewList = unrun(input.reviews as Runs<GitHubReviewFact>);
  const reviews: GitHubRead<readonly GitHubReviewFact[]> =
    reviewList.length > PAGES * PAGE
      ? { ok: false, why: `more than ${String(PAGES * PAGE)} reviews` }
      : { ok: true, value: reviewList };
  const reviewScreen: ReviewScreen =
    reviews.ok && needsReviewHistory(reviewList, policy.policy.logins)
      ? screenReviews(reviewList, historyOf(input), policy.policy.logins)
      : NOTHING_TO_SCREEN;
  return judgeGitHubGate(policy.policy, {
    number: input.number,
    base: input.base,
    headSha: input.head_sha,
    config: input.config,
    paths: files.slice(0, PAGE),
    ...(unlistedFiles === undefined ? {} : { unlistedFiles }),
    labels: [...input.labels, ...linked.labels],
    unknownReasons: [...linked.reasons, ...fileReasons],
    reviews,
    reviewScreen,
    ci: ciOf(input),
  });
}

/** The keys `pr gate` printed, as it serialised them. */
function keysOf(report: JudgedGate['report']): Record<string, unknown> {
  const json = JSON.parse(JSON.stringify(report)) as Record<string, unknown>;
  return Object.fromEntries(golden.keys.filter((key) => key in json).map((key) => [key, json[key]]));
}

describe('fixture provenance (GitHub tracker)', () => {
  it('records the plugin commit and a digest of each source file', () => {
    expect(golden.source.repo).toBe('geeera/product-team-plugin');
    expect(golden.source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(golden.source.sha256)).toEqual([
      'scripts/pr',
      'scripts/ptlib/review.py',
      'scripts/ptlib/project.py',
      'scripts/ptlib/teamconfig.py',
      'scripts/ptlib/provenance.py',
      'scripts/ptlib/checks.py',
    ]);
    for (const digest of Object.values(golden.source.sha256)) {
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('marks only the listed divergences', () => {
    for (const c of golden.cases) {
      if (c.diverges !== null) {
        expect(STRICTER.has(c.diverges), c.name).toBe(true);
      }
    }
    expect(new Set(golden.cases.flatMap((c) => (c.diverges === null ? [] : [c.diverges])))).toEqual(STRICTER);
  });
});

describe('pr gate outside a console job (GitHub tracker)', () => {
  const agreeing = golden.cases.filter((c) => c.diverges === null);
  const stricter = golden.cases.filter((c) => c.diverges !== null);

  it.each(agreeing)('$name', async ({ input, output }) => {
    const { report, missingCodes, securityCodes } = await judged(input);
    expect(keysOf(report)).toEqual(output);
    expect(missingCodes).toHaveLength(report.missing.length);
    expect(securityCodes).toHaveLength(report.security_reasons.length);
  });

  it.each(stricter)(
    '$name ($diverges): stricter, never passing where the plugin does not',
    async ({ input, output }) => {
      const { report } = await judged(input);
      expect(report.passed, 'the console passes only if the plugin does').toBe(false);
      expect(keysOf(report), 'a listed divergence that no longer diverges must leave the list').not.toEqual(
        output,
      );
      const required = new Set<string>(report.required);
      for (const role of output.required ?? []) {
        // A refusal requires nothing; a judgement requires at least what the plugin did.
        if (report.required.length > 0) {
          expect(required.has(role), role).toBe(true);
        }
      }
    },
  );
});
