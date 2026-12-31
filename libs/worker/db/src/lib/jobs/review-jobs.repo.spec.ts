import { env } from 'cloudflare:test';
import {
  OWNER_ACCOUNT_ID,
  REVIEW_REFUSED_COMMITS_MAX,
  REVIEW_TRIES_PER_PULL_REQUEST_MAX,
} from '@shared/contracts';
import { seedGitHubProject } from '../../testing/tracker-kit';
import { VERDICT_ROW_HEAD as HEAD, pullRequest, signer, ulid, verdict } from '../../testing/verdict-rows';
import { ReviewJobsRepo, reviewDedupeKeyOf, reviewsAskable, type ReviewTarget } from './review-jobs.repo';

// #1567: how often a run may ask one role again on a pull request, across its commits, against a real D1.

const repo = new ReviewJobsRepo(env.DB);
const at = (minute: number): string => `2026-12-02T10:${String(minute).padStart(2, '0')}:00.000Z`;
const head = (n: number): string => n.toString(16).padStart(40, '0');

async function world(number = 5, headRef = 'feature/x') {
  const slug = await seedGitHubProject();
  const by = await signer();
  const id = await pullRequest(slug, number, { headRef });
  const target: ReviewTarget = { projectSlug: slug, number, headSha: HEAD, baseRef: 'dev' };
  /** `count` commits refused by a run's reviews, from `minute` on. */
  const refuse = async (count: number, minute = 1, pull = id): Promise<void> => {
    for (let n = 0; n < count; n += 1) {
      await verdict(slug, pull, by, at(minute + n), 'changes-requested', {
        headSha: head(minute + n),
        askedBy: 'run',
      });
    }
  };
  /** A review by `role` that ended without a verdict on the commit `headSha`. */
  const end = async (
    options: { headSha?: string; number?: number; state?: string; role?: string; minute?: number } = {},
  ): Promise<void> => {
    const role = options.role ?? 'reviewer';
    await env.DB.prepare(
      `INSERT INTO jobs (id, account_id, project_slug, kind, role, requested_by, state, dedupe_key, payload, created_at)
       VALUES (?1, ?2, ?3, 'review', ?4, 'job:step', ?5, ?6, '{"base_ref":"dev"}', ?7)`,
    )
      .bind(
        ulid(),
        OWNER_ACCOUNT_ID,
        slug,
        role,
        options.state ?? 'failed',
        `${slug}:review:${String(options.number ?? number)}:${options.headSha ?? head(1)}:${role}`,
        at(options.minute ?? 1),
      )
      .run();
  };
  return { slug, by, id, target, refuse, end, history: () => repo.historyOf(target, 'reviewer') };
}

/** Whether the condition inside a run's insert admits a review by `roles`. */
async function isAskable(target: ReviewTarget, roles: readonly ('qa' | 'reviewer')[]): Promise<boolean> {
  const condition = reviewsAskable(target, roles);
  const row = await env.DB.prepare(`SELECT ${condition.sql(1)} AS askable`)
    .bind(...condition.extra)
    .first<{ askable: number }>();
  return row?.askable === 1;
}

describe('commits a role asked for changes on', () => {
  it('holds a run at the limit, for that role alone, inside the insert too', async () => {
    const w = await world();
    await w.refuse(REVIEW_REFUSED_COMMITS_MAX - 1);
    expect(await w.history()).toMatchObject({ refusedCommits: 2, hasVerdict: false });
    expect(await isAskable(w.target, ['reviewer'])).toBe(true);
    await w.refuse(1, 8);
    expect(await w.history()).toMatchObject({ refusedCommits: 3 });
    expect(await isAskable(w.target, ['reviewer'])).toBe(false);
    expect(await isAskable(w.target, ['qa', 'reviewer'])).toBe(false);
    expect(await isAskable(w.target, ['qa'])).toBe(true);
  });

  it('counts a commit once and an approval never', async () => {
    const w = await world();
    for (const minute of [1, 2, 3]) {
      await verdict(w.slug, w.id, w.by, at(minute), 'changes-requested', {
        headSha: head(1),
        askedBy: 'run',
      });
      await verdict(w.slug, w.id, w.by, at(minute + 10), 'approved', { headSha: head(minute + 3) });
    }
    expect((await w.history()).refusedCommits).toBe(0);
    const run = await world();
    for (const minute of [1, 2]) {
      await run.refuse(1);
      await verdict(run.slug, run.id, run.by, at(minute + 10), 'approved', {
        headSha: head(minute + 3),
        askedBy: 'run',
      });
    }
    expect((await run.history()).refusedCommits).toBe(1);
  });

  it.each([
    ['asked for after them starts over', 20, 0],
    ['asked for before them, answered later, does not', 0, 3],
    ['asked for between them keeps the others, one of the same moment too', 2, 2],
  ])('a review the owner %s', async (_name, askedMinute, left) => {
    const w = await world();
    await w.refuse(3);
    await verdict(w.slug, w.id, w.by, at(30), 'approved', { headSha: head(9), askedAt: at(askedMinute) });
    expect((await w.history()).refusedCommits).toBe(left);
  });

  it('counts every unmerged pull request from the same branch, not a merged one or another branch', async () => {
    const w = await world();
    const others = [
      await pullRequest(w.slug, 1, { state: 'closed' }),
      await pullRequest(w.slug, 2, { state: 'merged' }),
      await pullRequest(w.slug, 3, { state: 'closed', headRef: 'feature/y' }),
      await pullRequest(w.slug, 4, { state: 'open' }),
      await pullRequest(w.slug, 6, { state: 'open' }),
    ];
    await env.DB.prepare(`UPDATE pull_requests SET head_fork = 1 WHERE id = ?1`).bind(others[4]).run();
    for (const [index, id] of others.entries()) {
      await w.refuse(index + 1, 10 * (index + 1), id);
    }
    expect((await w.history()).refusedCommits).toBe(1 + 4);
  });
});

describe('what the counts tell apart', () => {
  it('counts a commit refused on two pull requests of the branch as two reviews', async () => {
    const w = await world();
    const other = await pullRequest(w.slug, 6);
    for (const id of [w.id, other]) {
      await verdict(w.slug, id, w.by, at(1), 'changes-requested', { headSha: head(1), askedBy: 'run' });
    }
    expect((await w.history()).refusedCommits).toBe(2);
  });

  it('counts a fork’s own reviews', async () => {
    const w = await world();
    await env.DB.prepare(`UPDATE pull_requests SET head_fork = 1 WHERE id = ?1`).bind(w.id).run();
    await w.refuse(3);
    await w.end();
    expect(await w.history()).toMatchObject({ refusedCommits: 3, endedWithoutVerdict: 1 });
  });

  it('does not start over with the owner’s review of another role', async () => {
    const w = await world();
    await w.refuse(3);
    await verdict(w.slug, w.id, w.by, at(30), 'approved', { headSha: head(9), role: 'qa' });
    expect((await w.history()).refusedCommits).toBe(3);
  });

  it('does not start over with a review that has a parent job', async () => {
    const w = await world();
    await w.refuse(3);
    const parentJobId = await verdict(w.slug, w.id, w.by, at(29), 'approved', { askedBy: 'run' });
    await verdict(w.slug, w.id, w.by, at(30), 'approved', { headSha: head(9), parentJobId });
    expect((await w.history()).refusedCommits).toBe(3);
  });
});

describe('changes requested on a commit that another pull request carries', () => {
  it('refuses a run there too, whatever the branch, until the owner’s review answers', async () => {
    const w = await world();
    const other = await pullRequest(w.slug, 6, { headRef: 'feature/z' });
    await verdict(w.slug, other, w.by, at(1), 'changes-requested', { askedBy: 'run' });
    expect(await w.history()).toMatchObject({ hasVerdict: true, refusedCommits: 0 });
    expect(await isAskable(w.target, ['reviewer'])).toBe(false);
    expect(await isAskable({ ...w.target, headSha: head(7) }, ['reviewer'])).toBe(true);
    await verdict(w.slug, w.id, w.by, at(5), 'approved', { headSha: head(9) });
    expect((await w.history()).hasVerdict).toBe(true);
    await verdict(w.slug, other, w.by, at(6), 'approved');
    expect((await w.history()).hasVerdict).toBe(false);
    const third = await pullRequest(w.slug, 8, { headRef: 'feature/w' });
    await verdict(w.slug, third, w.by, at(7), 'changes-requested', { askedBy: 'run' });
    await verdict(w.slug, other, w.by, at(8), 'approved');
    expect((await w.history()).hasVerdict).toBe(false);
    expect(await isAskable(w.target, ['reviewer'])).toBe(true);
  });

  it('is of its project only, and an approval there answers nothing here', async () => {
    const [w, elsewhere] = [await world(), await world()];
    await verdict(elsewhere.slug, elsewhere.id, w.by, at(1), 'changes-requested', { askedBy: 'run' });
    const other = await pullRequest(w.slug, 6);
    await verdict(w.slug, other, w.by, at(1), 'approved', { askedBy: 'run' });
    expect((await w.history()).hasVerdict).toBe(false);
  });
});

describe('reviews that ended without a verdict', () => {
  it('holds a run at the limit across commits, for that role alone', async () => {
    const w = await world();
    for (let n = 1; n < REVIEW_TRIES_PER_PULL_REQUEST_MAX; n += 1) {
      await w.end({ headSha: head(n), state: (['finished', 'failed', 'lost'] as const)[n % 3] ?? 'failed' });
    }
    await w.end({ state: 'cancelled' });
    await w.end({ role: 'qa' });
    await w.end({ number: 55 });
    expect(await w.history()).toMatchObject({ endedWithoutVerdict: 5, ended: 0 });
    expect(await isAskable(w.target, ['reviewer'])).toBe(true);
    await w.end({ headSha: head(8) });
    expect(await isAskable(w.target, ['reviewer'])).toBe(false);
    expect(await isAskable(w.target, ['qa'])).toBe(true);
  });

  it('does not count a review that gave a verdict, and starts over with the owner’s', async () => {
    const w = await world();
    await verdict(w.slug, w.id, w.by, at(1), 'approved', { headSha: head(1), askedBy: 'run' });
    await env.DB.prepare(`UPDATE jobs SET dedupe_key = ?2 WHERE project_slug = ?1`)
      .bind(w.slug, reviewDedupeKeyOf(w.slug, 5, head(1), 'reviewer'))
      .run();
    await w.end({ minute: 2 });
    await w.end({ minute: 12 });
    expect((await w.history()).endedWithoutVerdict).toBe(2);
    await verdict(w.slug, w.id, w.by, at(20), 'approved', { headSha: head(9), askedAt: at(10) });
    expect((await w.history()).endedWithoutVerdict).toBe(1);
  });

  it('finds them by the index over review keys, not the project’s whole history', async () => {
    const w = await world();
    const condition = reviewsAskable(w.target, ['reviewer']);
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN SELECT ${condition.sql(1)}`)
      .bind(...condition.extra)
      .all<{ detail: string }>();
    const plan = results.map((row) => row.detail).join('\n');
    expect(plan).toContain('jobs_review_target');
    expect(plan).toContain('verdicts_commit');
    expect(plan).not.toMatch(/SCAN (t|r|o|q)\b|jobs_queue/);
  });
});
