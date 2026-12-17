import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, emptyDecisionImportStats } from '@shared/contracts';
import { AT, seedGitHubProject } from '../../testing/tracker-kit';
import type { NewAuditEvent } from '../accounts/audit.repo';
import { DecisionImportsRepo, START_CURSOR } from './imports.repo';

const repo = (): DecisionImportsRepo => new DecisionImportsRepo(env.DB);
const LATER = '2026-11-04T10:05:00.000Z';
// `imports.requested_by` is a `users` row; a ULID-shaped id as the CHECK wants.
const OWNER_USER_ID = '01HMP0RTREP000000000000000';

function audit(kind: 'decision-import.started' | 'decision-import.stopped', slug: string): NewAuditEvent {
  return {
    accountId: OWNER_ACCOUNT_ID,
    at: AT,
    actorKind: 'user',
    actor: OWNER_USER_ID,
    kind,
    target: slug,
    details: {},
  };
}

const stop = (slug: string, now: string) => repo().stop(slug, now, audit('decision-import.stopped', slug));

async function auditKindsOf(slug: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT kind FROM audit_events WHERE target = ?1 AND kind LIKE 'decision-import.%' ORDER BY id`,
  )
    .bind(slug)
    .all<{ kind: string }>();
  return results.map((row) => row.kind);
}

beforeAll(async () => {
  await env.DB.prepare(
    `INSERT INTO users (id, provider, provider_user_id, login, created_at, last_seen_at)
     VALUES (?1, 'github', '424299', 'importer', ?2, ?2)`,
  )
    .bind(OWNER_USER_ID, AT)
    .run();
});

async function started(slug: string) {
  const run = await repo().start({
    projectSlug: slug,
    requestedBy: OWNER_USER_ID,
    now: AT,
    resumes: null,
    audit: audit('decision-import.started', slug),
  });
  if (run === 'active') {
    throw new Error('expected a new run');
  }
  return run;
}

describe('DecisionImportsRepo', () => {
  it('starts a queued run at the start of the list, and refuses a second live run of the project', async () => {
    const slug = await seedGitHubProject();
    const run = await started(slug);
    expect(run).toMatchObject({ state: 'queued', cursor: START_CURSOR, stats: emptyDecisionImportStats() });
    expect(
      await repo().start({
        projectSlug: slug,
        requestedBy: OWNER_USER_ID,
        now: AT,
        resumes: null,
        audit: audit('decision-import.started', slug),
      }),
    ).toBe('active');
    expect((await repo().latest(slug))?.id).toBe(run.id);
  });

  it('saves progress with up to 50 samples per reason inside the 4 KiB stats', async () => {
    const slug = await seedGitHubProject();
    const run = await started(slug);
    // Wider than today's GitHub: six-digit issues, ten-digit comment ids, seven-digit counts.
    const samples = Array.from({ length: 50 }, (_, index) => ({
      issue: 100_000 + index,
      commentId: 9_900_000_000 + index,
      day: '2026-11-14',
    }));
    const empty = emptyDecisionImportStats();
    const skipped = Object.fromEntries(Object.keys(empty.skipped).map((reason) => [reason, 1_234_567]));
    const stats = {
      ...empty,
      read: 9_876_543,
      imported: 1_234_567,
      pages: 98_765,
      skipped: skipped as typeof empty.skipped,
      samples: { edited: samples, invalid: samples },
    };
    const cursor = {
      since: '2026-11-01T00:00:00.000Z',
      page: 2,
      lastCommentId: 77,
      notBefore: null,
      failedTicks: 0,
    };
    expect(await repo().save(run.id, { state: 'running', cursor, stats, error: null, now: LATER })).toBe(
      true,
    );
    expect(await repo().latest(slug)).toMatchObject({ state: 'running', cursor, stats, updatedAt: LATER });
  });

  it('stops a live run once; a tick saving afterwards cannot revive it', async () => {
    const slug = await seedGitHubProject();
    const run = await started(slug);
    expect(await stop(slug, LATER)).toMatchObject({ state: 'failed', error: 'stopped' });
    expect(await stop(slug, LATER)).toBeNull();
    const progress = {
      state: 'running',
      cursor: START_CURSOR,
      stats: emptyDecisionImportStats(),
      error: null,
      now: LATER,
    } as const;
    expect(await repo().save(run.id, progress)).toBe(false);
    expect((await repo().latest(slug))?.state).toBe('failed');
    // The stopped tick's own progress is still kept, and the run stays stopped.
    const cursor = { ...START_CURSOR, lastCommentId: 42 };
    expect(
      await repo().keepStoppedProgress(run.id, { cursor, stats: progress.stats, now: LATER }, run),
    ).toEqual({ kept: true, handedOn: false });
    expect(await repo().latest(slug)).toMatchObject({ state: 'failed', error: 'stopped', cursor });
  });

  it('keeps only stopped runs’ progress, never a finished or failed one’s', async () => {
    const slug = await seedGitHubProject();
    const run = await started(slug);
    expect((await repo().latest(slug))?.state).toBe('queued');
    const stats = emptyDecisionImportStats();
    await repo().save(run.id, { state: 'failed', cursor: START_CURSOR, stats, error: 'github', now: LATER });
    expect(
      await repo().keepStoppedProgress(run.id, { cursor: START_CURSOR, stats, now: LATER }, run),
    ).toEqual({
      kept: false,
      handedOn: false,
    });
  });

  it('resumes with a rate-limit wait still ahead, drops one already past, and starts the failed-tick streak over', async () => {
    const slug = await seedGitHubProject();
    const run = await started(slug);
    const waiting = {
      ...START_CURSOR,
      lastCommentId: 7,
      notBefore: '2026-11-04T10:30:00.000Z',
      failedTicks: 2,
    };
    const stats = emptyDecisionImportStats();
    await repo().save(run.id, { state: 'running', cursor: waiting, stats, error: null, now: LATER });
    const stopped = await stop(slug, LATER);
    const resumed = await repo().start({
      projectSlug: slug,
      requestedBy: OWNER_USER_ID,
      now: LATER,
      resumes: stopped,
      audit: audit('decision-import.started', slug),
    });
    expect(resumed).toMatchObject({ cursor: { ...waiting, failedTicks: 0 } });

    const later = resumed === 'active' ? null : await stop(slug, '2026-11-04T11:00:00.000Z');
    const past = await repo().start({
      projectSlug: slug,
      requestedBy: OWNER_USER_ID,
      now: '2026-11-04T11:00:00.000Z',
      resumes: later,
      audit: audit('decision-import.started', slug),
    });
    expect(past).toMatchObject({ cursor: { lastCommentId: 7, notBefore: null, failedTicks: 0 } });
  });

  it('resumes a stopped run from its cursor and counts, and lists only live runs as due', async () => {
    const slug = await seedGitHubProject();
    const run = await started(slug);
    const cursor = {
      since: '2026-11-01T00:00:00.000Z',
      page: 1,
      lastCommentId: 9,
      notBefore: null,
      failedTicks: 0,
    };
    const stats = { ...emptyDecisionImportStats(), read: 9, imported: 2 };
    await repo().save(run.id, { state: 'running', cursor, stats, error: null, now: LATER });
    const stopped = await stop(slug, LATER);
    expect((await repo().due(10)).map((due) => due.id)).not.toContain(run.id);
    const resumed = await repo().start({
      projectSlug: slug,
      requestedBy: OWNER_USER_ID,
      now: LATER,
      resumes: stopped,
      audit: audit('decision-import.started', slug),
    });
    expect(resumed).toMatchObject({ state: 'queued', cursor, stats });
    expect((await repo().due(10)).map((due) => (resumed === 'active' ? -1 : due.id))).toContain(
      resumed === 'active' ? -1 : resumed.id,
    );
    expect((await repo().latestOf([slug])).map((latest) => latest.state)).toEqual(['queued']);
  });

  it('audits a start and a stop that took effect, and nothing for a refused start or a second stop (#1445)', async () => {
    const slug = await seedGitHubProject();
    await started(slug);
    expect(
      await repo().start({
        projectSlug: slug,
        requestedBy: OWNER_USER_ID,
        now: AT,
        resumes: null,
        audit: audit('decision-import.started', slug),
      }),
    ).toBe('active');
    await stop(slug, LATER);
    expect(await stop(slug, LATER)).toBeNull();
    expect(await auditKindsOf(slug)).toEqual(['decision-import.started', 'decision-import.stopped']);
  });

  it("hands a stopped tick's progress to the run resumed before the tick ended, unless that run moved on (#1445)", async () => {
    const slug = await seedGitHubProject();
    const run = await started(slug);
    const stats = emptyDecisionImportStats();
    const from = { cursor: { ...START_CURSOR, lastCommentId: 5 }, stats: { ...stats, read: 5 } };
    await repo().save(run.id, { state: 'running', ...from, error: null, now: LATER });
    const stopped = await stop(slug, LATER);
    const resumed = await repo().start({
      projectSlug: slug,
      requestedBy: OWNER_USER_ID,
      now: LATER,
      resumes: stopped,
      audit: audit('decision-import.started', slug),
    });
    if (resumed === 'active') {
      throw new Error('expected a resumed run');
    }
    // The stopped tick read on to comment 9 after «Продолжить» copied comment 5.
    const progress = {
      cursor: { ...START_CURSOR, lastCommentId: 9 },
      stats: { ...stats, read: 9 },
      now: LATER,
    };
    expect(await repo().keepStoppedProgress(run.id, progress, from)).toEqual({ kept: true, handedOn: true });
    expect(await repo().latest(slug)).toMatchObject({
      id: resumed.id,
      state: 'queued',
      cursor: { lastCommentId: 9 },
      stats: { read: 9 },
    });

    // Another project's live run at the very same place is never touched.
    const otherSlug = await seedGitHubProject();
    const other = await started(otherSlug);
    await repo().save(other.id, { state: 'running', ...from, error: null, now: LATER });
    await repo().keepStoppedProgress(run.id, progress, from);
    expect(await repo().latest(otherSlug)).toMatchObject({
      cursor: { lastCommentId: 5 },
      stats: { read: 5 },
    });

    // A resumed run that has read past `from` itself keeps its own place.
    const ahead = { cursor: { ...START_CURSOR, lastCommentId: 12 }, stats: { ...stats, read: 12 } };
    await repo().save(resumed.id, { state: 'running', ...ahead, error: null, now: LATER });
    expect(await repo().keepStoppedProgress(run.id, progress, from)).toEqual({ kept: true, handedOn: false });
    expect(await repo().latest(slug)).toMatchObject({ cursor: { lastCommentId: 12 }, stats: { read: 12 } });
  });
});
