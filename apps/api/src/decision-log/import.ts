import {
  DECISION_IMPORT_SAMPLE_MAX,
  OWNER_ACCOUNT_ID,
  type DecisionImportError,
  type DecisionImportSample,
  type DecisionImportSkipReason,
  type DecisionImportStats,
} from '@shared/contracts';
import { ownerAnswerReadingOf } from '@shared/owner-grammar';
import { withoutInvisibles } from '@shared/plain-text';
import { errorFieldsOf, type Logger } from '@worker/core';
import {
  DecisionImportsRepo,
  DecisionLogRepo,
  OwnWritesRepo,
  OwnerConnectionsRepo,
  type DecisionImportCursor,
  type DecisionImportRecord,
  type ProjectRow,
} from '@worker/db';
import { entryOfReading, isStorableReading } from '@worker/decision-log';
import {
  GitHubClient,
  GitHubError,
  githubPath,
  parseRepoName,
  type GitHubPath,
  type RepoName,
} from '@worker/github';
import { githubUrlOrNull } from '@worker/read-models';
import type { GitHubConnection } from '../github';
import type { SubrequestBudget } from './budget';

/** GitHub's page size for the repository-wide comment list: one subrequest reads 100 comments. */
export const IMPORT_COMMENTS_PER_PAGE = 100;
/**
 * Ticks in a row that may fail for a reason of the console's own (a D1 error, a bug) before the run stops with
 * `internal`: three ticks is 15 minutes of the 5-minute Cron, enough to ride out a transient D1 or deploy blip, and
 * a run never stays `running` forever on a failure that repeats. «Продолжить» starts the streak over.
 */
export const IMPORT_FAILED_TICKS_MAX = 3;
/** A cold isolate mints a repository token first: the installation lookup and the mint. */
export const IMPORT_TOKEN_SUBREQUESTS = 2;

/** A comment of `GET /repos/{o}/{r}/issues/comments`, as much as the import judges. */
interface RepoComment {
  readonly id: number;
  readonly body: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly issue_url: string;
  readonly html_url: string;
  readonly user: { readonly id: number; readonly login: string } | null;
}

interface IssueFacts {
  readonly number: number;
  readonly title: string;
  readonly url: string | null;
  readonly labels: readonly string[];
  readonly isPullRequest: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isRepoComment(value: unknown): value is RepoComment {
  if (!isRecord(value)) {
    return false;
  }
  const user = value['user'];
  return (
    Number.isSafeInteger(value['id']) &&
    typeof value['body'] === 'string' &&
    typeof value['created_at'] === 'string' &&
    typeof value['updated_at'] === 'string' &&
    typeof value['issue_url'] === 'string' &&
    typeof value['html_url'] === 'string' &&
    (user === null ||
      (isRecord(user) && Number.isSafeInteger(user['id']) && typeof user['login'] === 'string'))
  );
}

interface IssueRead {
  readonly number: number;
  readonly title: string;
  readonly html_url: string;
  readonly labels: readonly unknown[];
  readonly pull_request?: unknown;
}

function isIssueRead(value: unknown): value is IssueRead {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value['number']) &&
    typeof value['title'] === 'string' &&
    typeof value['html_url'] === 'string' &&
    Array.isArray(value['labels'])
  );
}

function labelNamesOf(labels: readonly unknown[]): string[] {
  return labels.flatMap((label) =>
    typeof label === 'string'
      ? [label]
      : isRecord(label) && typeof label['name'] === 'string'
        ? [label['name']]
        : [],
  );
}

const ISSUE_URL = /\/issues\/([1-9][0-9]{0,9})$/u;

/** The issue a comment of the repository-wide list is on, from its `issue_url`; `null` for anything else. */
export function issueNumberOf(issueUrl: string): number | null {
  const match = ISSUE_URL.exec(issueUrl);
  return match?.[1] === undefined ? null : Number(match[1]);
}

/** The page the cursor stands on, oldest comment first; `since` bounds `updated_at`, which is never before creation. */
function pagePathOf(repo: RepoName, cursor: DecisionImportCursor): GitHubPath {
  return cursor.since === null
    ? githubPath`/repos/${repo}/issues/comments?sort=created&direction=asc&per_page=${IMPORT_COMMENTS_PER_PAGE}&page=${cursor.page}`
    : githubPath`/repos/${repo}/issues/comments?sort=created&direction=asc&per_page=${IMPORT_COMMENTS_PER_PAGE}&page=${cursor.page}&since=${cursor.since}`;
}

/** What one judged comment became. */
type Verdict =
  | { readonly kind: 'imported'; readonly masked: boolean }
  | { readonly kind: 'skipped'; readonly reason: DecisionImportSkipReason };

export interface ImportTickContext {
  readonly db: D1Database;
  readonly environment: string;
  readonly github: GitHubConnection;
  readonly now: Date;
  readonly logger: Logger;
}

/** A tick ran out of subrequests before it judged this comment; the cursor stays before it. */
class BudgetSpent extends Error {
  constructor() {
    super('decision import budget spent');
    this.name = 'BudgetSpent';
  }
}

type SampleList = DecisionImportSample[];

/** A run's counts as one tick adds to them. */
interface TickCounts {
  pages: number;
  read: number;
  imported: number;
  masked: number;
  skipped: Record<DecisionImportSkipReason, number>;
  samples: { edited: SampleList; invalid: SampleList };
}

function countsOf(stats: DecisionImportStats): TickCounts {
  return {
    ...stats,
    skipped: { ...stats.skipped },
    samples: { edited: [...stats.samples.edited], invalid: [...stats.samples.invalid] },
  };
}

function errorCodeOf(error: GitHubError): DecisionImportError {
  switch (error.problem.type) {
    case 'github-not-found':
    case 'github-app-not-installed':
    case 'github-auth':
    case 'github-permission-not-accepted':
      return 'no-access';
    default:
      return 'github';
  }
}

/**
 * One import run's share of a Cron tick (#1327 S4, architect note §7): reads the repository's comments oldest first,
 * a page per subrequest, and judges each one exactly as the webhook capture does, plus the import's own rules.
 * Provenance never comes from the bytes (#1402): the author's **numeric** id must be the connected owner's (a login is
 * display only), the comment must be unedited (`updated_at == created_at`), its first owner command line must be an
 * answer outside quotes, code and team notes (`ownerAnswerReadingOf`), and a `decision`-form body is admitted only when
 * the console itself wrote that comment as an answer with the same revision (`own_writes`). The log's UNIQUE indexes
 * keep the first decision per comment and per revision, so a re-run writes nothing twice. Every entry is
 * `via: 'import'`: history only, read by nothing that authorises. Progress (cursor and counts) is saved after every
 * page; a rate limit parks the run until GitHub's reset, any other GitHub failure stops it with a code, resumable
 * from the cursor.
 */
export async function advanceImport(
  context: ImportTickContext,
  run: DecisionImportRecord,
  project: ProjectRow,
  budget: SubrequestBudget,
): Promise<void> {
  const { db, logger, now } = context;
  const runs = new DecisionImportsRepo(db);
  const fields = { slug: project.slug, importId: run.id };
  let cursor = run.cursor;
  const stats = countsOf(run.stats);
  // The run's place as last stored: what «Продолжить» copies if the owner stops and resumes while this tick works.
  let stored = { cursor: run.cursor, stats: run.stats };
  /** False once the owner stopped the run: what this tick judged is still kept on the stopped row. */
  const save = async (
    state: DecisionImportRecord['state'],
    error: DecisionImportError | null = null,
  ): Promise<boolean> => {
    const at = now.toISOString();
    if (await runs.save(run.id, { state, cursor, stats, error, now: at })) {
      stored = { cursor, stats: { ...countsOf(stats) } };
      return true;
    }
    const outcome = await runs.keepStoppedProgress(run.id, { cursor, stats, now: at }, stored);
    logger.info('decision import no longer live', {
      ...fields,
      progressKept: outcome.kept,
      progressHandedOn: outcome.handedOn,
    });
    return false;
  };
  if (cursor.notBefore !== null && Date.parse(cursor.notBefore) > now.getTime()) {
    return;
  }
  cursor = { ...cursor, notBefore: null };
  const connection = await new OwnerConnectionsRepo(db).find(context.environment);
  if (connection === null) {
    await save('failed', 'owner-not-connected');
    return;
  }
  // The #1128 limit until T-4: the one connection is the owner account's, on GitHub-tracked projects.
  if (
    project.account_id !== OWNER_ACCOUNT_ID ||
    project.tracker !== 'github' ||
    project.provider !== 'github'
  ) {
    await save('failed', 'no-access');
    return;
  }
  if (!budget.spend(IMPORT_TOKEN_SUBREQUESTS)) {
    return;
  }
  const repo = parseRepoName(project.repo);
  const client = new GitHubClient(context.github.fetch, context.github.auth.tokenSourceFor(repo));
  const judge = new CommentJudge(context, project, repo, client, budget, {
    userId: connection.user_id,
    login: connection.login,
  });
  /** Moves the cursor past `comment`, the last one judged and counted: a retry starts after it, never on it. */
  const passed = (comment: RepoComment): void => {
    cursor = { ...cursor, since: comment.created_at, page: 1, lastCommentId: comment.id };
  };
  try {
    while (budget.spend()) {
      const page = await client.paginateBounded(pagePathOf(repo, cursor), isRepoComment, { maxPages: 1 });
      let last: RepoComment | null = null;
      try {
        for (const comment of page.items) {
          if (comment.id <= cursor.lastCommentId) {
            continue;
          }
          const verdict = await judge.verdictOf(comment);
          stats.read += 1;
          if (verdict.kind === 'imported') {
            stats.imported += 1;
            stats.masked += verdict.masked ? 1 : 0;
          } else {
            stats.skipped[verdict.reason] += 1;
            sample(stats.samples, verdict.reason, comment);
          }
          last = comment;
        }
      } catch (error: unknown) {
        // Whatever stopped the page (the budget, a rate limit, a GitHub or console failure), the comments judged so
        // far are counted: the cursor passes them, so the next tick or «Продолжить» neither re-counts them nor
        // reports their entries as duplicates (#1327 S4 QA).
        if (last !== null) {
          passed(last);
        }
        if (!(error instanceof BudgetSpent)) {
          throw error;
        }
        await save('running');
        return;
      }
      stats.pages += 1;
      if (last === null) {
        cursor = { ...cursor, page: cursor.page + 1 };
      } else {
        passed(last);
      }
      cursor = { ...cursor, failedTicks: 0 };
      if (page.complete) {
        if (await save('done')) {
          logger.info('decision import done', { ...fields, read: stats.read, imported: stats.imported });
        }
        return;
      }
      // The owner may have stopped the run meanwhile: the page is kept, nothing more is read.
      if (!(await save('running'))) {
        return;
      }
    }
    await save('running');
  } catch (error: unknown) {
    if (error instanceof GitHubError && error.problem.type === 'github-rate-limit') {
      const waitSeconds = error.problem.retryAfter ?? 60;
      cursor = { ...cursor, notBefore: new Date(now.getTime() + waitSeconds * 1000).toISOString() };
      logger.warn('decision import rate limited', { ...fields, waitSeconds });
      await save('running');
      return;
    }
    if (error instanceof GitHubError) {
      const code = errorCodeOf(error);
      logger.warn('decision import stopped', { ...fields, code, githubStatus: error.githubStatus });
      await save('failed', code);
      return;
    }
    const failedTicks = cursor.failedTicks + 1;
    cursor = { ...cursor, failedTicks };
    logger.error('decision import tick failed', { ...fields, failedTicks, error: errorFieldsOf(error) });
    if (failedTicks >= IMPORT_FAILED_TICKS_MAX) {
      await save('failed', 'internal');
      return;
    }
    await save('running');
    throw error;
  }
}

/** `edited` and `invalid` comments are listed for the owner (up to the cap); other reasons are counts only. */
function sample(
  samples: TickCounts['samples'],
  reason: DecisionImportSkipReason,
  comment: RepoComment,
): void {
  const issue = issueNumberOf(comment.issue_url);
  // A malformed GitHub timestamp loses the link, never the run's stats (their guard would refuse the whole object).
  const day = /^\d{4}-\d{2}-\d{2}T/.test(comment.created_at) ? comment.created_at.slice(0, 10) : null;
  if (issue === null || day === null || (reason !== 'edited' && reason !== 'invalid')) {
    return;
  }
  const list = samples[reason];
  if (list.length < DECISION_IMPORT_SAMPLE_MAX) {
    list.push({ issue, commentId: comment.id, day });
  }
}

/** Judges one comment at a time; issue reads are cached for the tick and paid from the budget. */
class CommentJudge {
  private readonly issues = new Map<number, IssueFacts | null>();
  private readonly ownWrites: OwnWritesRepo;
  private readonly log: DecisionLogRepo;

  constructor(
    private readonly context: ImportTickContext,
    private readonly project: ProjectRow,
    private readonly repo: RepoName,
    private readonly client: GitHubClient,
    private readonly budget: SubrequestBudget,
    private readonly owner: { readonly userId: number; readonly login: string },
  ) {
    this.ownWrites = new OwnWritesRepo(context.db);
    this.log = new DecisionLogRepo(context.db);
  }

  async verdictOf(comment: RepoComment): Promise<Verdict> {
    // Provenance: the numeric id, never the login (a renamed or impersonating account keeps or lacks the id).
    if (comment.user === null || comment.user.id !== this.owner.userId) {
      return { kind: 'skipped', reason: 'not-owner' };
    }
    if (comment.updated_at !== comment.created_at) {
      return { kind: 'skipped', reason: 'edited' };
    }
    const reading = ownerAnswerReadingOf(comment.body);
    if (reading.kind === 'invalid') {
      return { kind: 'skipped', reason: 'invalid' };
    }
    if (!isStorableReading(reading)) {
      return { kind: 'skipped', reason: 'no-command' };
    }
    if (reading.kind === 'decision') {
      const write = await this.ownWrites.answerOf(comment.id);
      if (write === null || write.revision !== reading.revision) {
        this.context.logger.warn('decision import refused', {
          slug: this.project.slug,
          commentId: comment.id,
          reason: 'not-own-write',
        });
        return { kind: 'skipped', reason: 'not-own-write' };
      }
    }
    const number = issueNumberOf(comment.issue_url);
    const issue = number === null ? null : await this.issueOf(number);
    if (issue === null) {
      return { kind: 'skipped', reason: 'issue-gone' };
    }
    if (issue.isPullRequest) {
      return { kind: 'skipped', reason: 'pull-request' };
    }
    const entry = entryOfReading(
      reading,
      {
        accountId: this.project.account_id,
        projectSlug: this.project.slug,
        comment: { id: comment.id, url: githubUrlOrNull(comment.html_url), createdAt: comment.created_at },
        issue,
        decidedBy: { kind: 'owner', login: this.owner.login, userId: String(this.owner.userId) },
      },
      'import',
    );
    const outcome = await this.log.append(entry, this.context.now.toISOString());
    return outcome === 'appended'
      ? { kind: 'imported', masked: entry.maskedTexts > 0 }
      : { kind: 'skipped', reason: outcome };
  }

  /** The issue, read once per tick; `null` when GitHub no longer has it. */
  private async issueOf(number: number): Promise<IssueFacts | null> {
    const cached = this.issues.get(number);
    if (cached !== undefined) {
      return cached;
    }
    if (!this.budget.spend()) {
      throw new BudgetSpent();
    }
    let facts: IssueFacts | null;
    try {
      const read = await this.client.getJson(githubPath`/repos/${this.repo}/issues/${number}`, isIssueRead);
      facts = {
        number: read.number,
        title: withoutInvisibles(read.title),
        url: githubUrlOrNull(read.html_url),
        labels: labelNamesOf(read.labels),
        isPullRequest: read.pull_request !== undefined && read.pull_request !== null,
      };
    } catch (error: unknown) {
      if (!(error instanceof GitHubError && error.problem.type === 'github-not-found')) {
        throw error;
      }
      facts = null;
    }
    this.issues.set(number, facts);
    return facts;
  }
}
