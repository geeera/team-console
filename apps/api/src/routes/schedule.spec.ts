import { env } from 'cloudflare:test';
import { OWNER_ACCOUNT_ID, isScheduleDto, type ScheduleDto, type ScheduleEntry } from '@shared/contracts';
import { createLogger } from '@worker/core';
import { SchedulesRepo } from '@worker/db';
import type { ApiEnv } from '../env';
import { ApiGitHub } from '../github';
import { sweepSchedules } from '../jobs/schedule-sweep';
import { resumeAccounts, stopAccount } from '../testing/account-stop-kit';
import { localEnv } from '../testing/github-kit';
import { claim, runnerOf, startRun } from '../testing/orchestration-kit';
import { cancelJobsInFlight, sendAsRunner, setProjectAccessSource } from '../testing/runner-kit';
import { seedMembership, seedSessionUser, sendAsSession } from '../testing/session-kit';
import { seedTrackerProject, send, slugOf } from '../testing/tracker-kit';

// #1037 (#633 slice 4): the project's scheduled start on local D1, through the whole app — the owner's save and the
// subscription consent, the Team settings save switching an unconsented schedule off, and the Cron's fires and skips.
// Who reaches each route at all is proven cell by cell in tracker-matrix.spec.ts; the slot maths in schedule.spec.ts
// of the contracts.

const P = '/api/v1/projects';
const EVERY_DAY = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const pathOf = (slug: string): string => `${P}/${slug}/schedule`;
const put = (slug: string, body: unknown): Promise<Response> => send('PUT', pathOf(slug), body);

async function scheduleOf(slug: string): Promise<ScheduleDto> {
  const response = await send('GET', pathOf(slug));
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  if (!isScheduleDto(body)) {
    throw new Error('not a ScheduleDto');
  }
  return body;
}

async function auditsOf(kind: string, target: string): Promise<Record<string, unknown>[]> {
  const { results } = await env.DB.prepare(
    `SELECT details FROM audit_events WHERE kind = ?1 AND target = ?2 ORDER BY id`,
  )
    .bind(kind, target)
    .all<{ details: string }>();
  return results.map((row) => JSON.parse(row.details) as Record<string, unknown>);
}

/** An entry whose slot is the whole minute `minutesAgo` before `now`, in UTC. */
function entryAt(now: Date, minutesAgo: number): ScheduleEntry {
  const slot = new Date(Math.floor(now.getTime() / 60_000) * 60_000 - minutesAgo * 60_000);
  const time = `${String(slot.getUTCHours()).padStart(2, '0')}:${String(slot.getUTCMinutes()).padStart(2, '0')}`;
  return { days: [...EVERY_DAY], time };
}

/** A project with a consented schedule on, saved an hour before `now` so its slot is due. */
async function scheduledProject(now: Date, minutesAgo = 1): Promise<string> {
  const { slug } = await seedTrackerProject();
  const saved = await put(slug, {
    enabled: true,
    timezone: 'UTC',
    entries: [entryAt(now, minutesAgo)],
    acceptUnattendedRisk: true,
  });
  expect(saved.status).toBe(200);
  await env.DB.prepare(`UPDATE schedules SET updated_at = ?2 WHERE project_slug = ?1`)
    .bind(slug, new Date(now.getTime() - 3_600_000).toISOString())
    .run();
  return slug;
}

/** A runner serving `slug` that the console saw just now, so `availabilityOf` reads `ready`. */
async function readyRunner(slug: string): Promise<void> {
  const runner = await runnerOf(slug);
  await env.DB.prepare(`UPDATE runners SET last_seen_at = ?2 WHERE id = ?1`)
    .bind(runner.id, new Date().toISOString())
    .run();
}

function sweep(now: Date): Promise<number> {
  const logger = createLogger({ service: 'spec' }, () => undefined);
  return sweepSchedules({ env: localEnv() as ApiEnv, github: new ApiGitHub(), logger }, now);
}

beforeEach(async () => {
  // D1 is shared by the file's cases: other cases' schedules and runs would be this sweep's too.
  await cancelJobsInFlight();
  await env.DB.prepare(`UPDATE schedules SET enabled = 0`).run();
  await env.DB.prepare(`UPDATE team_state SET orchestrate_run_id = NULL, orchestrate_steps = 0`).run();
});

describe('GET …/schedule', () => {
  it('reads a project without a schedule as off, no entries, Kyiv time', async () => {
    const { slug } = await seedTrackerProject();
    expect(await scheduleOf(slug)).toEqual({
      enabled: false,
      timezone: 'Europe/Kyiv',
      entries: [],
      accessSource: 'subscription',
      acceptedRiskAt: null,
      nextFireAt: null,
      last: null,
      canManage: true,
    });
  });

  it('is read by a member of the account, who is told they cannot manage it', async () => {
    const { slug } = await seedTrackerProject();
    const member = await seedSessionUser('member');
    await seedMembership(OWNER_ACCOUNT_ID, member.userId, 'member');
    const response = await sendAsSession(member, 'GET', pathOf(slug));
    expect(response.status).toBe(200);
    expect(((await response.json()) as ScheduleDto).canManage).toBe(false);
    expect(
      (await sendAsSession(member, 'PUT', pathOf(slug), { enabled: false, timezone: 'UTC', entries: [] }))
        .status,
    ).toBe(403);
  });
});

describe('PUT …/schedule', () => {
  it('refuses an invalid body with 422 schedule-invalid naming the field, and writes nothing', async () => {
    const { slug } = await seedTrackerProject();
    const response = await put(slug, {
      enabled: true,
      timezone: 'UTC',
      entries: [{ days: ['mon'], time: '25:00' }],
    });
    expect(response.status).toBe(422);
    expect(await slugOf(response)).toBe('schedule-invalid');
    expect(((await response.json()) as { field: string }).field).toBe('entries[0].time');
    expect((await scheduleOf(slug)).entries).toEqual([]);
  });

  it('switches a schedule on under api_key with no consent, and audits the save', async () => {
    const { slug } = await seedTrackerProject();
    await setProjectAccessSource(slug, 'api_key');
    const response = await put(slug, {
      enabled: true,
      timezone: 'Europe/Kyiv',
      entries: [{ days: ['fri', 'mon'], time: '23:15' }],
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as ScheduleDto;
    expect(body).toMatchObject({
      enabled: true,
      accessSource: 'api_key',
      acceptedRiskAt: null,
      entries: [{ days: ['mon', 'fri'], time: '23:15' }],
    });
    expect(body.nextFireAt).not.toBeNull();
    expect(await auditsOf('schedule.enabled', slug)).toEqual([
      {
        enabled: true,
        was: false,
        entries: 1,
        timezone: 'Europe/Kyiv',
        accessSource: 'api_key',
        consent: false,
      },
    ]);
  });

  it('needs the consent to switch it on under a subscription; an edit of a consented schedule does not ask again', async () => {
    const { slug } = await seedTrackerProject();
    const on = { enabled: true, timezone: 'UTC', entries: [{ days: ['mon'], time: '04:21' }] };
    const refused = await put(slug, on);
    expect(refused.status).toBe(422);
    expect(await slugOf(refused)).toBe('schedule-consent-required');
    expect((await scheduleOf(slug)).enabled).toBe(false);
    expect(await auditsOf('schedule.enabled', slug)).toEqual([]);

    const consented = await put(slug, { ...on, acceptUnattendedRisk: true });
    expect(consented.status).toBe(200);
    expect(((await consented.json()) as ScheduleDto).acceptedRiskAt).not.toBeNull();
    expect(await auditsOf('schedule.enabled', slug)).toEqual([
      expect.objectContaining({ accessSource: 'subscription', consent: true }),
    ]);
    expect((await put(slug, { ...on, entries: [{ days: ['tue'], time: '05:00' }] })).status).toBe(200);
    expect(await auditsOf('schedule.changed', slug)).toEqual([
      expect.objectContaining({ enabled: true, was: true, consent: false }),
    ]);

    // Off, then on again: switching it on asks every time.
    expect((await put(slug, { ...on, enabled: false })).status).toBe(200);
    expect((await put(slug, on)).status).toBe(422);
  });
});

describe('the Team settings save and the consent', () => {
  it('switches an unconsented schedule off when the project moves to a subscription, and audits it', async () => {
    const { slug } = await seedTrackerProject();
    await setProjectAccessSource(slug, 'api_key');
    expect(
      (await put(slug, { enabled: true, timezone: 'UTC', entries: [{ days: ['mon'], time: '04:21' }] }))
        .status,
    ).toBe(200);
    const config = await send('GET', `${P}/${slug}/team-config`);
    const { revision } = (await config.json()) as { revision: number };
    const moved = await send(
      'PUT',
      `${P}/${slug}/team-config`,
      { config: { schema: 'team-config/v1', access: { source: 'subscription' } } },
      { ifMatch: `"${String(revision)}"` },
    );
    expect(moved.status).toBe(200);
    expect(await scheduleOf(slug)).toMatchObject({ enabled: false, accessSource: 'subscription' });
    expect(await auditsOf('schedule.disabled', slug)).toEqual([{ reason: 'access-source' }]);
  });

  it('drops the consent when the project moves to api_key, so the next subscription asks again', async () => {
    const { slug } = await seedTrackerProject();
    expect(
      (
        await put(slug, {
          enabled: true,
          timezone: 'UTC',
          entries: [{ days: ['mon'], time: '04:21' }],
          acceptUnattendedRisk: true,
        })
      ).status,
    ).toBe(200);
    await setProjectAccessSource(slug, 'api_key');
    expect(await scheduleOf(slug)).toMatchObject({ enabled: true, acceptedRiskAt: null });
    expect(await auditsOf('schedule.disabled', slug)).toEqual([]);
  });
});

describe('the Cron’s scheduled starts', () => {
  it('starts a run for a due slot, as the schedule, once', async () => {
    const now = new Date();
    const slug = await scheduledProject(now);
    await readyRunner(slug);
    expect(await sweep(now)).toBe(1);

    const step = await env.DB.prepare(`SELECT requested_by, kind FROM jobs WHERE project_slug = ?1`)
      .bind(slug)
      .first<{ requested_by: string; kind: string }>();
    expect(step).toEqual({ requested_by: `schedule:${slug}`, kind: 'orchestrate' });
    expect((await auditsOf('orchestration.started', slug))[0]).toMatchObject({ via: 'schedule' });
    const schedule = await scheduleOf(slug);
    expect(schedule.last).toMatchObject({ outcome: 'started', slotAt: entrySlotIso(now, 1) });
    expect(await auditsOf('schedule.fired', slug)).toEqual([
      expect.objectContaining({ slot: entrySlotIso(now, 1), outcome: 'started' }),
    ]);

    // The next tick finds the slot acted on.
    expect(await sweep(new Date(now.getTime() + 60_000))).toBe(0);
    expect(await auditsOf('schedule.fired', slug)).toHaveLength(1);
  });

  it('skips a slot while a run is on', async () => {
    const now = new Date();
    const slug = await scheduledProject(now);
    await readyRunner(slug);
    expect((await startRun(slug)).status).toBe(201);
    await sweep(now);
    expect((await scheduleOf(slug)).last?.outcome).toBe('run-active');
  });

  it('skips a slot while the team is paused, and leaves the pause', async () => {
    const now = new Date();
    const slug = await scheduledProject(now);
    await readyRunner(slug);
    expect((await send('POST', `${P}/${slug}/team/pause`, {})).status).toBe(201);
    await sweep(now);
    expect((await scheduleOf(slug)).last?.outcome).toBe('paused');
    const state = await env.DB.prepare(`SELECT paused_at FROM team_state WHERE project_slug = ?1`)
      .bind(slug)
      .first<{ paused_at: string | null }>();
    expect(state?.paused_at).not.toBeNull();
  });

  it('skips a slot while the account is stopped (#1559)', async () => {
    const now = new Date();
    const slug = await scheduledProject(now);
    await readyRunner(slug);
    await stopAccount(OWNER_ACCOUNT_ID)();
    try {
      await sweep(now);
    } finally {
      await resumeAccounts();
    }
    expect((await scheduleOf(slug)).last?.outcome).toBe('account-stopped');
    expect(await env.DB.prepare(`SELECT 1 FROM jobs WHERE project_slug = ?1`).bind(slug).first()).toBeNull();
  });

  it('skips a slot when no runner is ready to take it', async () => {
    const now = new Date();
    const slug = await scheduledProject(now);
    await sweep(now);
    expect((await scheduleOf(slug)).last?.outcome).toBe('no-runner');
    expect(await env.DB.prepare(`SELECT 1 FROM jobs WHERE project_slug = ?1`).bind(slug).first()).toBeNull();
  });

  it('skips a slot while the connected runner runs no team steps, and says so before the slot too (#1734)', async () => {
    const now = new Date();
    const slug = await scheduledProject(now);
    const runner = await runnerOf(slug);
    expect((await startRun(slug)).status).toBe(201);
    const step = await claim(runner);
    const refused = await sendAsRunner(runner, 'POST', `/api/v1/runner/jobs/${step.job.id}/finish`, {
      result: 'failed',
      summary: 'not enabled',
      metrics: { reason: 'kind-not-run' },
    });
    expect(refused.status).toBe(200);
    expect((await send('POST', `${P}/${slug}/orchestration/stop`, {})).status).toBe(200);
    expect((await scheduleOf(slug)).startRefused).toBe(true);
    expect(await sweep(now)).toBe(0);
    expect((await scheduleOf(slug)).last?.outcome).toBe('kind-not-run');
  });

  it('starts a run for a slot whose runner the limits policy holds: the step waits queued for the reset (#1326)', async () => {
    const now = new Date();
    const slug = await scheduledProject(now);
    // The project's one runner, online, with a rejected five-hour reading: the default policy holds it at zero.
    const runner = await runnerOf(slug);
    await env.DB.prepare(`UPDATE runners SET last_seen_at = ?2 WHERE id = ?1`)
      .bind(runner.id, now.toISOString())
      .run();
    const at = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const reset = new Date(now.getTime() + 2 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    await env.DB.prepare(
      `INSERT INTO runner_limit_readings (runner_id, account_id, limit_window, status, utilization, resets_at, limiting, observed_at, received_at)
       SELECT id, account_id, 'five_hour', 'rejected', 1, ?2, 1, ?3, ?3 FROM runners WHERE id = ?1`,
    )
      .bind(runner.id, reset, at)
      .run();

    expect(await sweep(now)).toBe(1);
    expect((await scheduleOf(slug)).last?.outcome).toBe('started');
    const step = await env.DB.prepare(`SELECT state, kind FROM jobs WHERE project_slug = ?1`)
      .bind(slug)
      .first<{ state: string; kind: string }>();
    expect(step).toEqual({ state: 'queued', kind: 'orchestrate' });
  });

  it('records Start’s own refusal: an Actions project on a subscription is never dispatched', async () => {
    const now = new Date();
    const slug = await scheduledProject(now);
    await env.DB.prepare(`UPDATE projects SET dispatch = 'actions' WHERE slug = ?1`).bind(slug).run();
    await sweep(now);
    expect((await scheduleOf(slug)).last?.outcome).toBe('access-source-hosted');
    expect(await env.DB.prepare(`SELECT 1 FROM jobs WHERE project_slug = ?1`).bind(slug).first()).toBeNull();
  });

  it('claims a slot once, even for two entries at the same minute or two ticks at once', async () => {
    const now = new Date();
    const { slug } = await seedTrackerProject();
    await readyRunner(slug);
    const entry = entryAt(now, 1);
    expect(
      (
        await put(slug, {
          enabled: true,
          timezone: 'UTC',
          entries: [entry, entry],
          acceptUnattendedRisk: true,
        })
      ).status,
    ).toBe(200);
    await env.DB.prepare(`UPDATE schedules SET updated_at = ?2 WHERE project_slug = ?1`)
      .bind(slug, new Date(now.getTime() - 3_600_000).toISOString())
      .run();
    const repo = new SchedulesRepo(env.DB);
    const slot = entrySlotIso(now, 1);
    expect(
      await Promise.all([
        repo.claimSlot(slug, slot, now.toISOString()),
        repo.claimSlot(slug, slot, now.toISOString()),
      ]),
    ).toEqual(expect.arrayContaining([true, false]));
    expect(await sweep(now)).toBe(0);
  });

  it('claims nothing for a schedule on under a subscription without consent', async () => {
    const now = new Date();
    const slug = await scheduledProject(now);
    await readyRunner(slug);
    await env.DB.prepare(`UPDATE schedules SET accepted_risk_at = NULL WHERE project_slug = ?1`)
      .bind(slug)
      .run();
    expect(await sweep(now)).toBe(0);
    expect((await scheduleOf(slug)).last).toBeNull();
  });

  it('skips a slot reached more than 30 minutes late, never catching it up', async () => {
    const now = new Date();
    const slug = await scheduledProject(now, 31);
    await readyRunner(slug);
    await sweep(now);
    expect((await scheduleOf(slug)).last?.outcome).toBe('late');
    expect(await env.DB.prepare(`SELECT 1 FROM jobs WHERE project_slug = ?1`).bind(slug).first()).toBeNull();
  });

  it('never fires a slot that was already past when the schedule was saved', async () => {
    const now = new Date();
    const { slug } = await seedTrackerProject();
    await readyRunner(slug);
    expect(
      (
        await put(slug, {
          enabled: true,
          timezone: 'UTC',
          entries: [entryAt(now, 1)],
          acceptUnattendedRisk: true,
        })
      ).status,
    ).toBe(200);
    expect(await sweep(now)).toBe(0);
    expect((await scheduleOf(slug)).last).toBeNull();
  });

  it('does nothing for a schedule that is off', async () => {
    const now = new Date();
    const slug = await scheduledProject(now);
    await readyRunner(slug);
    expect((await put(slug, { enabled: false, timezone: 'UTC', entries: [entryAt(now, 1)] })).status).toBe(
      200,
    );
    await env.DB.prepare(`UPDATE schedules SET updated_at = ?2 WHERE project_slug = ?1`)
      .bind(slug, new Date(now.getTime() - 3_600_000).toISOString())
      .run();
    expect(await sweep(now)).toBe(0);
    expect((await scheduleOf(slug)).last).toBeNull();
  });
});

function entrySlotIso(now: Date, minutesAgo: number): string {
  return new Date(Math.floor(now.getTime() / 60_000) * 60_000 - minutesAgo * 60_000).toISOString();
}
