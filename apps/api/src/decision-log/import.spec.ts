import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  decisionImportSkippedTotal,
  emptyDecisionImportStats,
  type OwnerDecisionRecord,
} from '@shared/contracts';
import { decisionComment } from '@shared/owner-grammar';
import { createLogger } from '@worker/core';
import {
  DecisionImportsRepo,
  DecisionLogRepo,
  OwnWritesRepo,
  type DecisionImportRecord,
  type NewAuditEvent,
} from '@worker/db';
import type { ApiEnv } from '../env';
import { ApiGitHub } from '../github';
import { json, resetProjects, seedProject, stubGitHub, type GitHubCall } from '../testing/github-kit';
import { OWNER, fakeGitHub, resetOwnerConnections, seedConnection } from '../testing/owner-kit';
import { seedUser } from '../testing/session-kit';
import { IMPORT_FAILED_TICKS_MAX } from './import';
import { DECISION_LOG_SUBREQUESTS, sweepDecisionLog } from './sweep';

// #1327 S4: the one-time import's Cron ticks against a scripted GitHub. Provenance is judged outside the bytes.

const SLUG = 'history';
const REPO = 'acme/history';
const API = 'https://api.github.com';
const REVISION = 'b'.repeat(64);
const BASE = Date.parse('2026-10-01T09:00:00Z');

interface FakeComment {
  id: number;
  issue: number;
  body: string;
  author: { id: number; login: string } | null;
  createdAt: string;
  updatedAt?: string;
}

interface FakeIssue {
  number: number;
  title: string;
  labels?: string[];
  pull?: boolean;
  parent?: number;
}

/** A GitHub holding one repository's comments and issues, oldest first, paged as GitHub pages them. */
class FakeRepository {
  readonly comments: FakeComment[] = [];
  readonly issues = new Map<number, FakeIssue>();
  /** Answers every request with this once set (a rate limit, an outage). */
  failure: (() => Response) | null = null;
  /** Fails the n-th read of the comment list (1-based) with a 500. */
  failListRead: number | null = null;
  /**
   * Runs before an issue read: a `Response` answers it instead (a rate limit, an outage mid-page); `null` lets the
   * read through. It may act meanwhile, as the owner's «Остановить» while a tick works.
   */
  onIssueRead: ((issue: number) => Promise<Response | null>) | null = null;
  private listReads = 0;
  private seq = 0;

  issue(issue: FakeIssue): this {
    this.issues.set(issue.number, issue);
    return this;
  }

  /** A comment `seq` seconds after BASE (whole seconds, as GitHub sends them). */
  comment(issue: number, body: string, author: FakeComment['author'] = OWNER, edited = false): FakeComment {
    this.seq += 1;
    const createdAt = new Date(BASE + this.seq * 1000).toISOString().replace('.000Z', 'Z');
    const comment: FakeComment = {
      id: 5_000_000 + this.seq,
      issue,
      body,
      author,
      createdAt,
      ...(edited ? { updatedAt: new Date(BASE + this.seq * 1000 + 60_000).toISOString() } : {}),
    };
    this.comments.push(comment);
    if (!this.issues.has(issue)) {
      this.issue({ number: issue, title: `Item ${String(issue)}` });
    }
    return comment;
  }

  read = async (call: GitHubCall): Promise<Response> => {
    if (this.failure !== null) {
      return this.failure();
    }
    const path = call.url.pathname;
    if (path === `/repos/${REPO}/issues/comments`) {
      return this.page(call.url);
    }
    const parent = /^\/repos\/acme\/history\/issues\/(\d+)\/parent$/.exec(path);
    if (parent !== null) {
      const number = this.issues.get(Number(parent[1]))?.parent;
      return number === undefined
        ? json(404, { message: 'Not Found' })
        : json(200, {
            number,
            title: 'Epic',
            html_url: `https://github.com/${REPO}/issues/${String(number)}`,
          });
    }
    const issue = /^\/repos\/acme\/history\/issues\/(\d+)$/.exec(path);
    if (issue !== null && this.onIssueRead !== null) {
      const answer = await this.onIssueRead(Number(issue[1]));
      if (answer !== null) {
        return answer;
      }
    }
    const found = issue === null ? undefined : this.issues.get(Number(issue[1]));
    if (found === undefined) {
      return json(404, { message: 'Not Found' });
    }
    return json(200, {
      number: found.number,
      title: found.title,
      html_url: `https://github.com/${REPO}/${found.pull === true ? 'pull' : 'issues'}/${String(found.number)}`,
      labels: (found.labels ?? []).map((name) => ({ name })),
      ...(found.pull === true ? { pull_request: { url: 'x' } } : {}),
    });
  };

  private page(url: URL): Response {
    const page = Number(url.searchParams.get('page') ?? '1');
    this.listReads += 1;
    if (this.failListRead === this.listReads) {
      return json(500, { message: 'boom' });
    }
    const perPage = Number(url.searchParams.get('per_page') ?? '30');
    const since = url.searchParams.get('since');
    const listed = this.comments.filter(
      (comment) => since === null || Date.parse(comment.updatedAt ?? comment.createdAt) >= Date.parse(since),
    );
    const items = listed.slice((page - 1) * perPage, page * perPage).map((comment) => ({
      id: comment.id,
      body: comment.body,
      created_at: comment.createdAt,
      updated_at: comment.updatedAt ?? comment.createdAt,
      issue_url: `${API}/repos/${REPO}/issues/${String(comment.issue)}`,
      html_url: `https://github.com/${REPO}/issues/${String(comment.issue)}#issuecomment-${String(comment.id)}`,
      user: comment.author,
    }));
    const headers: Record<string, string> = {};
    if (listed.length > page * perPage) {
      const next = new URL(url);
      next.searchParams.set('page', String(page + 1));
      headers['Link'] = `<${next.href}>; rel="next"`;
    }
    return json(200, items, headers);
  }
}

function record(issue: number, revision = REVISION): OwnerDecisionRecord {
  return {
    command: 'approve',
    questions: [
      {
        number: 1,
        text: 'Which storage do we use?',
        options: [
          { letter: 'a', text: 'Cloudflare R2' },
          { letter: 'b', text: 'SeaweedFS' },
        ],
        recommended: 'a',
        chosen: 'b',
      },
    ],
    ownerSaid: 'Без облака',
    categories: ['scope'],
    via: 'web',
    revision,
    decidedAt: '2026-10-01T09:00:00.000Z',
    item: { slug: SLUG, number: issue, key: null, url: null },
  };
}

async function recordOwnWrite(comment: FakeComment, revision = REVISION): Promise<void> {
  await new OwnWritesRepo(env.DB).record({
    commentId: comment.id,
    repo: REPO,
    issueNumber: comment.issue,
    kind: 'answer',
    bodyHash: null,
    url: `https://github.com/${REPO}/issues/${String(comment.issue)}#issuecomment-${String(comment.id)}`,
    createdAt: comment.createdAt,
    revision,
  });
}

interface Tick {
  readonly calls: GitHubCall[];
  readonly logs: string[];
}

async function tick(fake: FakeRepository, at = new Date('2026-12-14T10:00:00.000Z')): Promise<Tick> {
  const stub = stubGitHub(fake.read);
  const logs: string[] = [];
  await sweepDecisionLog(
    env as unknown as ApiEnv,
    at,
    createLogger({ service: 'test' }, (line) => logs.push(line)),
    new ApiGitHub({ fetch: stub.fetch }),
  );
  return { calls: stub.calls, logs };
}

function importAudit(kind: 'decision-import.started' | 'decision-import.stopped', at: string): NewAuditEvent {
  return {
    accountId: OWNER_ACCOUNT_ID,
    at,
    actorKind: 'user',
    actor: requester,
    kind,
    target: SLUG,
    details: {},
  };
}

async function start(resumes: DecisionImportRecord | null = null): Promise<DecisionImportRecord> {
  const run = await new DecisionImportsRepo(env.DB).start({
    projectSlug: SLUG,
    requestedBy: requester,
    now: '2026-12-14T09:00:00.000Z',
    resumes,
    audit: importAudit('decision-import.started', '2026-12-14T09:00:00.000Z'),
  });
  if (run === 'active') {
    throw new Error('an import is already live');
  }
  return run;
}

async function latest(): Promise<DecisionImportRecord> {
  const run = await new DecisionImportsRepo(env.DB).latest(SLUG);
  if (run === null) {
    throw new Error('no import run');
  }
  return run;
}

interface Row {
  comment_id: number;
  item_number: number;
  form: string;
  command: string;
  owner_said: string;
  text: string;
  via: string;
  decided_by_user_id: string;
  decided_at: string;
  kind: string | null;
  epic_number: number | null;
}

async function rows(): Promise<Row[]> {
  const { results } = await env.DB.prepare(
    `SELECT comment_id, item_number, form, command, owner_said, text, via, decided_by_user_id, decided_at, kind,
       epic_number FROM decision_log WHERE project_slug = ?1 ORDER BY comment_id`,
  )
    .bind(SLUG)
    .all<Row>();
  return results;
}

async function untilDone(fake: FakeRepository, maxTicks = 20): Promise<number> {
  for (let ticks = 1; ticks <= maxTicks; ticks += 1) {
    await tick(fake);
    if ((await latest()).state !== 'running' && (await latest()).state !== 'queued') {
      return ticks;
    }
  }
  throw new Error('the import never finished');
}

let requester = '';

beforeEach(async () => {
  requester = await seedUser('owner');
  await resetProjects();
  await env.DB.prepare('DELETE FROM own_writes').run();
  await resetOwnerConnections();
  await seedConnection(fakeGitHub(), { environment: env.ENVIRONMENT });
  await seedProject(SLUG, REPO);
});

describe('the decision import tick (#1327 S4)', () => {
  it('imports only the owner’s unedited answers and counts every other comment by its reason', async () => {
    const fake = new FakeRepository();
    fake.issue({ number: 1, title: 'Хранилище', labels: ['owner:scope'] });
    fake.issue({ number: 9, title: 'A pull request', pull: true });
    fake.comment(1, '/approve ok', { id: 5, login: 'someone' });
    // The owner's login on another account (a rename, an impersonation): the id decides, never the login.
    fake.comment(1, '/approve ok', { id: 666, login: OWNER.login });
    fake.comment(1, '/approve edited later', OWNER, true);
    fake.comment(1, 'Thanks, I will look tomorrow.');
    fake.comment(1, '> /approve looks right\n\nquoting the owner above');
    fake.comment(1, '```\n/approve\n```');
    fake.comment(1, '**PM** — the owner answered:\n\n/approve looks right');
    fake.comment(1, '/reject — owner (2026-02-30, hub chat): «нет»');
    fake.comment(9, '/approve merge it');
    fake.comment(404, '/approve the issue is gone');
    fake.issues.delete(404);
    fake.comment(1, '/approve looks right, go ahead');
    fake.comment(1, '/approve \n\n_Answered by the owner in the team console: «да»_');
    fake.comment(
      1,
      '<!-- pt-owner-done -->\n**The owner reports this done.** DNS is in place\n\n_Answered by the owner in the team chat: «готово»_',
    );
    fake.comment(1, '/approve — owner (2026-12-09, hub chat): «принять все рекомендации». All answered.');
    fake.comment(1, '/reject — owner (2026-12-09, hub chat): «не сейчас» Recorded by the hub.');
    const secret = ['ghp', 'A'.repeat(36)].join('_');
    fake.comment(1, `/reject leaked ${secret} here`);
    await start();
    await tick(fake);

    const run = await latest();
    expect(run.state).toBe('done');
    expect(run.stats).toMatchObject({
      read: 16,
      imported: 6,
      masked: 1,
      skipped: {
        'not-owner': 2,
        edited: 1,
        'no-command': 4,
        invalid: 1,
        'not-own-write': 0,
        'pull-request': 1,
        'issue-gone': 1,
        duplicate: 0,
        'duplicate-revision': 0,
      },
    });
    expect(run.stats.samples.edited).toHaveLength(1);
    expect(run.stats.samples.invalid).toHaveLength(1);
    const stored = await rows();
    expect(stored.map((row) => [row.form, row.command])).toEqual([
      ['plain', 'approve'],
      ['legacy', 'approve'],
      ['legacy', 'done'],
      ['head-only', 'approve'],
      ['head-only', 'reject'],
      ['plain', 'reject'],
    ]);
    for (const row of stored) {
      expect(row).toMatchObject({ via: 'import', decided_by_user_id: String(OWNER.id), kind: 'scope' });
      // GitHub's `…:SSZ` stored in the log's one fixed-width format.
      expect(row.decided_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/);
    }
    expect(stored.at(-1)?.text).not.toContain(secret);
  });

  it('admits a decision-form comment only as the console’s own write of that revision, first per revision', async () => {
    const fake = new FakeRepository();
    const body = decisionComment(record(1));
    const own = fake.comment(1, body);
    await recordOwnWrite(own);
    // A forged record by the owner's account, never written by the console (#1402 acceptance).
    fake.comment(1, decisionComment(record(1, 'c'.repeat(64))));
    // The same bytes pasted on another issue: not the comment the console wrote.
    fake.comment(2, body);
    // A second own write for the same revision: the first decision holds.
    const second = fake.comment(1, decisionComment({ ...record(1), ownerSaid: 'Передумал' }));
    await recordOwnWrite(second);
    // An own write whose revision differs from the bytes' marker.
    const mismatched = fake.comment(1, decisionComment(record(1, 'd'.repeat(64))));
    await recordOwnWrite(mismatched, 'e'.repeat(64));
    await start();
    await tick(fake);

    const run = await latest();
    expect(run.stats.imported).toBe(1);
    expect(run.stats.skipped['not-own-write']).toBe(3);
    expect(run.stats.skipped['duplicate-revision']).toBe(1);
    expect((await rows()).map((row) => [row.comment_id, row.form])).toEqual([[own.id, 'decision']]);
  });

  it('re-runs idempotently: everything already imported is a duplicate and nothing is written twice', async () => {
    const fake = new FakeRepository();
    fake.comment(1, '/approve first');
    fake.comment(2, '/reject second');
    await start();
    await tick(fake);
    const before = await rows();
    expect(before).toHaveLength(2);

    await start();
    await tick(fake);
    const rerun = await latest();
    expect(rerun.state).toBe('done');
    expect(rerun.stats).toMatchObject({ read: 2, imported: 0, skipped: { duplicate: 2 } });
    expect(await rows()).toEqual(before);
    const mapped = await env.DB.prepare(
      `SELECT count(*) AS n FROM import_map WHERE project_slug = ?1 AND target_table = 'decision_log'`,
    )
      .bind(SLUG)
      .first<{ n: number }>();
    expect(mapped?.n).toBe(2);
  });

  it('stops at the subrequest budget and resumes across ticks without losing or recounting a comment', async () => {
    const fake = new FakeRepository();
    // Each answer on its own issue: one issue read per comment, so the budget runs out mid-page.
    for (let issue = 1; issue <= 130; issue += 1) {
      fake.comment(issue, `/approve answer ${String(issue)}`);
    }
    await start();
    const first = await tick(fake);
    expect(first.calls.length).toBeLessThanOrEqual(DECISION_LOG_SUBREQUESTS);
    const parked = await latest();
    expect(parked.state).toBe('running');
    expect(parked.stats.imported).toBeGreaterThan(0);
    expect(parked.stats.imported).toBeLessThan(130);
    expect(parked.cursor.lastCommentId).toBeGreaterThan(0);

    const ticks = await untilDone(fake);
    expect(ticks).toBeGreaterThan(1);
    const done = await latest();
    expect(done.stats).toMatchObject({ read: 130, imported: 130 });
    expect(decisionImportSkippedTotal(done.stats)).toBe(0);
    expect(await rows()).toHaveLength(130);
  });

  it('reads past a page boundary: the comment at `since` is neither lost nor counted twice', async () => {
    const fake = new FakeRepository();
    for (let n = 0; n < 230; n += 1) {
      // Mostly other authors, so pages are cheap and the boundary falls on a whole page.
      fake.comment(
        1,
        n % 50 === 0 ? `/approve number ${String(n)}` : 'chatter',
        n % 50 === 0 ? OWNER : { id: 7, login: 'bot' },
      );
    }
    await start();
    await untilDone(fake);
    const done = await latest();
    expect(done.stats).toMatchObject({ read: 230, imported: 5, skipped: { 'not-owner': 225 } });
    expect(done.stats.pages).toBeGreaterThanOrEqual(3);
  });

  it('parks on a rate limit until GitHub’s reset, then goes on from the cursor', async () => {
    const fake = new FakeRepository();
    fake.comment(1, '/approve before the limit');
    await start();
    fake.failure = () =>
      json(
        403,
        { message: 'API rate limit exceeded' },
        { 'x-ratelimit-remaining': '0', 'retry-after': '120' },
      );
    const at = new Date('2026-12-14T10:00:00.000Z');
    await tick(fake, at);
    const parked = await latest();
    expect(parked).toMatchObject({ state: 'running', cursor: { notBefore: '2026-12-14T10:02:00.000Z' } });

    fake.failure = null;
    const early = await tick(fake, new Date('2026-12-14T10:01:00.000Z'));
    expect(early.calls.filter((call) => call.url.pathname.endsWith('/issues/comments'))).toHaveLength(0);
    await tick(fake, new Date('2026-12-14T10:03:00.000Z'));
    expect(await latest()).toMatchObject({ state: 'done', stats: { imported: 1 } });
  });

  it('stops on a GitHub failure with a code and resumes from the saved page, not from the start', async () => {
    const fake = new FakeRepository();
    for (let n = 0; n < 150; n += 1) {
      fake.comment(
        1,
        n === 0 || n === 120 ? `/approve number ${String(n)}` : 'chatter',
        n === 0 || n === 120 ? OWNER : { id: 7, login: 'bot' },
      );
    }
    fake.failListRead = 2;
    await start();
    await tick(fake);
    const failed = await latest();
    expect(failed).toMatchObject({ state: 'failed', error: 'github', stats: { read: 100, imported: 1 } });

    fake.failListRead = null;
    await start(failed);
    await untilDone(fake);
    expect(await latest()).toMatchObject({ state: 'done', stats: { read: 150, imported: 2 } });
    expect(await rows()).toHaveLength(2);
  });

  /** Five owner answers, each on its own issue (one issue read per answer). */
  function fiveAnswers(): FakeRepository {
    const fake = new FakeRepository();
    for (let issue = 1; issue <= 5; issue += 1) {
      fake.comment(issue, `/approve answer ${String(issue)}`);
    }
    return fake;
  }

  /** The run's counts and log rows add up exactly once: no comment re-read, no entry reported as a duplicate. */
  async function expectCountedOnce(): Promise<void> {
    const done = await latest();
    expect(done.state).toBe('done');
    expect(done.stats).toMatchObject({ read: 5, imported: 5 });
    expect(decisionImportSkippedTotal(done.stats)).toBe(0);
    expect(await rows()).toHaveLength(5);
  }

  it('a rate limit on an issue read mid-page keeps what was judged and goes on after it, counting each comment once', async () => {
    const fake = fiveAnswers();
    fake.onIssueRead = (issue) =>
      Promise.resolve(
        issue === 3
          ? json(
              403,
              { message: 'API rate limit exceeded' },
              { 'x-ratelimit-remaining': '0', 'retry-after': '60' },
            )
          : null,
      );
    await start();
    await tick(fake, new Date('2026-12-14T10:00:00.000Z'));
    const parked = await latest();
    expect(parked).toMatchObject({
      state: 'running',
      stats: { read: 2, imported: 2 },
      cursor: { notBefore: '2026-12-14T10:01:00.000Z' },
    });
    expect(parked.cursor.lastCommentId).toBe(fake.comments[1]?.id);

    fake.onIssueRead = null;
    await tick(fake, new Date('2026-12-14T10:05:00.000Z'));
    await expectCountedOnce();
  });

  it('a GitHub 5xx on an issue read mid-page stops the run past what was judged; «Продолжить» counts each comment once', async () => {
    const fake = fiveAnswers();
    fake.onIssueRead = (issue) => Promise.resolve(issue === 4 ? json(502, { message: 'bad gateway' }) : null);
    await start();
    await tick(fake);
    const failed = await latest();
    expect(failed).toMatchObject({ state: 'failed', error: 'github', stats: { read: 3, imported: 3 } });
    expect(failed.cursor.lastCommentId).toBe(fake.comments[2]?.id);

    fake.onIssueRead = null;
    await start(failed);
    await tick(fake);
    await expectCountedOnce();
  });

  it('«Остановить» while a tick works keeps the tick’s progress on the stopped run; «Продолжить» counts each comment once', async () => {
    const fake = fiveAnswers();
    const runs = new DecisionImportsRepo(env.DB);
    fake.onIssueRead = async (issue) => {
      if (issue === 3) {
        await runs.stop(
          SLUG,
          '2026-12-14T10:00:01.000Z',
          importAudit('decision-import.stopped', '2026-12-14T10:00:01.000Z'),
        );
      }
      return null;
    };
    await start();
    await tick(fake);
    const stopped = await latest();
    // The page in hand is judged to its end and kept; nothing more is read.
    expect(stopped).toMatchObject({ state: 'failed', error: 'stopped', stats: { read: 5, imported: 5 } });
    expect(stopped.cursor.lastCommentId).toBe(fake.comments[4]?.id);

    fake.onIssueRead = null;
    await start(stopped);
    await tick(fake);
    await expectCountedOnce();
  });

  it('«Продолжить» pressed before the stopped tick ended takes the tick’s progress, so nothing is counted twice (#1445)', async () => {
    const fake = fiveAnswers();
    const runs = new DecisionImportsRepo(env.DB);
    fake.onIssueRead = async (issue) => {
      if (issue === 3) {
        const at = '2026-12-14T10:00:01.000Z';
        await start(await runs.stop(SLUG, at, importAudit('decision-import.stopped', at)));
      }
      return null;
    };
    await start();
    await tick(fake);
    // The resumed run was handed the stopped tick's place and counts.
    expect(await latest()).toMatchObject({ state: 'queued', stats: { read: 5, imported: 5 } });
    expect((await latest()).cursor.lastCommentId).toBe(fake.comments[4]?.id);

    fake.onIssueRead = null;
    await tick(fake);
    await expectCountedOnce();
  });

  it('«Продолжить» pressed while the tick reads a later page takes the progress after its last saved page (#1445 QA)', async () => {
    const fake = new FakeRepository();
    // A first full page of someone else's comments, saved before the owner's answers are read.
    for (let index = 0; index < 100; index += 1) {
      fake.comment(9, `note ${String(index)}`, { id: 77, login: 'someone' });
    }
    for (let issue = 101; issue <= 105; issue += 1) {
      fake.comment(issue, `/approve answer ${String(issue)}`);
    }
    const runs = new DecisionImportsRepo(env.DB);
    fake.onIssueRead = async (issue) => {
      if (issue === 103) {
        const at = '2026-12-14T10:00:01.000Z';
        await start(await runs.stop(SLUG, at, importAudit('decision-import.stopped', at)));
      }
      return null;
    };
    await start();
    await tick(fake);
    fake.onIssueRead = null;
    await untilDone(fake);
    expect((await latest()).stats).toMatchObject({
      read: 105,
      imported: 5,
      skipped: { 'not-owner': 100, duplicate: 0 },
    });
  });

  it('stops a run whose ticks keep failing for the console’s own reason after IMPORT_FAILED_TICKS_MAX ticks', async () => {
    const fake = fiveAnswers();
    await start();
    // The console's own failure, not GitHub's: the log's write throws (a D1 outage or a bug looks the same).
    const append = vi
      .spyOn(DecisionLogRepo.prototype, 'append')
      .mockRejectedValue(new Error('D1_ERROR: boom'));
    for (let n = 1; n < IMPORT_FAILED_TICKS_MAX; n += 1) {
      await expect(tick(fake)).resolves.toBeDefined();
      expect(await latest()).toMatchObject({ state: 'running', cursor: { failedTicks: n } });
    }
    await tick(fake);
    expect(await latest()).toMatchObject({ state: 'failed', error: 'internal', stats: { read: 0 } });

    append.mockRestore();
    await start(await latest());
    expect((await latest()).cursor.failedTicks).toBe(0);
    await tick(fake);
    await expectCountedOnce();
  });

  it('fails a run whose owner is not connected, and never reads GitHub for it', async () => {
    await resetOwnerConnections();
    const fake = new FakeRepository();
    fake.comment(1, '/approve hello');
    await start();
    const { calls } = await tick(fake);
    expect(await latest()).toMatchObject({
      state: 'failed',
      error: 'owner-not-connected',
      stats: emptyDecisionImportStats(),
    });
    expect(calls).toHaveLength(0);
  });

  it('fills each imported entry’s epic once from the sub-issue parent; no parent is no epic', async () => {
    const fake = new FakeRepository();
    fake.issue({ number: 1, title: 'Child', parent: 77 });
    fake.comment(1, '/approve child');
    fake.comment(2, '/approve orphan');
    await start();
    await tick(fake);
    await tick(fake);
    expect((await rows()).map((row) => [row.item_number, row.epic_number])).toEqual([
      [1, 77],
      [2, null],
    ]);
    const { calls } = await tick(fake);
    expect(calls.filter((call) => call.url.pathname.endsWith('/parent'))).toHaveLength(0);
  });

  it('one unreadable epic never holds back the entries behind it', async () => {
    const fake = new FakeRepository();
    fake.issue({ number: 1, title: 'Lost', parent: 70 });
    fake.issue({ number: 2, title: 'Flaky', parent: 71 });
    fake.issue({ number: 3, title: 'Fine', parent: 72 });
    fake.comment(1, '/approve lost');
    fake.comment(2, '/approve flaky');
    fake.comment(3, '/approve fine');
    const repository = fake.read;
    let flaky = true;
    fake.read = (call: GitHubCall): Promise<Response> => {
      if (call.url.pathname.endsWith('/issues/1/parent')) {
        // The app can no longer read this issue's links: no later tick will.
        return Promise.resolve(json(403, { message: 'Resource not accessible by integration' }));
      }
      if (flaky && call.url.pathname.endsWith('/issues/2/parent')) {
        return Promise.resolve(json(502, { message: 'bad gateway' }));
      }
      return repository(call);
    };
    await start();
    // The import and, with the budget left, the epic pass.
    await tick(fake);
    const checked = async (): Promise<number[]> => {
      const { results } = await env.DB.prepare(
        `SELECT epic_checked_at IS NOT NULL AS checked FROM decision_log WHERE project_slug = ?1 ORDER BY item_number`,
      )
        .bind(SLUG)
        .all<{ checked: number }>();
      return results.map((row) => row.checked);
    };
    // The refused entry is checked with no epic; the flaky one waits; the one behind both is read.
    expect((await rows()).map((row) => [row.item_number, row.epic_number])).toEqual([
      [1, null],
      [2, null],
      [3, 72],
    ]);
    expect(await checked()).toEqual([1, 0, 1]);

    flaky = false;
    const { calls } = await tick(fake);
    expect(
      calls.filter((call) => call.url.pathname.endsWith('/parent')).map((call) => call.url.pathname),
    ).toEqual([`/repos/${REPO}/issues/2/parent`]);
    expect((await rows()).map((row) => [row.item_number, row.epic_number])).toEqual([
      [1, null],
      [2, 71],
      [3, 72],
    ]);
    expect(await checked()).toEqual([1, 1, 1]);
  });

  /** The import's entries with an epic still to check, by item. */
  async function uncheckedItems(): Promise<number[]> {
    const { results } = await env.DB.prepare(
      `SELECT item_number FROM decision_log WHERE project_slug = ?1 AND epic_checked_at IS NULL ORDER BY item_number`,
    )
      .bind(SLUG)
      .all<{ item_number: number }>();
    return results.map((row) => row.item_number);
  }

  function twoChildren(): FakeRepository {
    const fake = new FakeRepository();
    fake.issue({ number: 1, title: 'First', parent: 70 });
    fake.issue({ number: 2, title: 'Second', parent: 71 });
    fake.comment(1, '/approve first');
    fake.comment(2, '/approve second');
    return fake;
  }

  it('a rate limit on an epic read ends the pass; the next tick reads every entry (#1445)', async () => {
    const fake = twoChildren();
    const repository = fake.read;
    let limited = true;
    fake.read = (call: GitHubCall): Promise<Response> =>
      limited && call.url.pathname.endsWith('/parent')
        ? Promise.resolve(
            json(
              403,
              { message: 'API rate limit exceeded' },
              { 'x-ratelimit-remaining': '0', 'retry-after': '60' },
            ),
          )
        : repository(call);
    await start();
    const { calls, logs } = await tick(fake);
    // The first refusal stops the pass: the entry behind it is not asked, and neither is marked checked.
    expect(calls.filter((call) => call.url.pathname.endsWith('/parent'))).toHaveLength(1);
    expect(logs.filter((line) => line.includes('decision log epic not read'))).toHaveLength(1);
    expect(await uncheckedItems()).toEqual([1, 2]);

    limited = false;
    await tick(fake);
    expect(await uncheckedItems()).toEqual([]);
    expect((await rows()).map((row) => [row.item_number, row.epic_number])).toEqual([
      [1, 70],
      [2, 71],
    ]);
  });

  it('a lost owner connection ends the epic pass without marking anything checked (#1445)', async () => {
    const fake = twoChildren();
    const repository = fake.read;
    let down = true;
    // The import itself completes; the parent reads fail so the epics are still unchecked afterwards.
    fake.read = (call: GitHubCall): Promise<Response> =>
      down && call.url.pathname.endsWith('/parent')
        ? Promise.resolve(json(502, { message: 'bad gateway' }))
        : repository(call);
    await start();
    await tick(fake);
    expect(await uncheckedItems()).toEqual([1, 2]);

    const logs: string[] = [];
    await sweepDecisionLog(
      env as unknown as ApiEnv,
      new Date('2026-12-14T10:05:00.000Z'),
      createLogger({ service: 'test' }, (line) => logs.push(line)),
      { connect: () => Promise.reject(new Error('owner connection lost')) },
    );
    expect(logs.filter((line) => line.includes('decision log epics not read'))).toHaveLength(1);
    expect(await uncheckedItems()).toEqual([1, 2]);

    down = false;
    await tick(fake);
    expect(await uncheckedItems()).toEqual([]);
  });
});
