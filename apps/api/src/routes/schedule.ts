import { Hono } from 'hono';
import {
  SCHEDULE_DEFAULT_TIMEZONE,
  checkScheduleInput,
  nextSlotOf,
  type AccessSource,
  type ScheduleDto,
} from '@shared/contracts';
import { problem, type ProblemExtensionValue, type WorkerContext, type WorkerHonoEnv } from '@worker/core';
import { RunnerRefusedKindsRepo, SchedulesRepo, TeamConfigRepo, type ScheduleRecord } from '@worker/db';
import { auditActorOf } from '../auth/scope';
import { trackerAccess, trackerProjectOfContext } from '../auth/tracker-access.middleware';
import type { ApiEnv } from '../env';
import { jsonBody } from '../json-body';
import { canManageProject } from '../projects/lookup';
import { SMALL_WRITE_MAX_BYTES, writeLimit } from '../tracker/http';
import { jobAuditOf } from './jobs';

type Context = WorkerContext<ApiEnv>;

const P = '/api/v1/projects/:slug';

/** A project without a row reads as the default: off, no entries, Kyiv time (Q6). */
export function scheduleDtoOf(
  record: ScheduleRecord | null,
  accessSource: AccessSource,
  canManage: boolean,
  now: Date,
  isStartRefused: boolean,
): ScheduleDto {
  const enabled = record?.enabled ?? false;
  const entries = record?.entries ?? [];
  const timezone = record?.timezone ?? SCHEDULE_DEFAULT_TIMEZONE;
  const next = enabled ? nextSlotOf(entries, timezone, now) : null;
  return {
    enabled,
    timezone,
    entries,
    accessSource,
    acceptedRiskAt: record?.acceptedRiskAt ?? null,
    nextFireAt: next?.toISOString() ?? null,
    last:
      record?.lastSlotAt != null && record.lastFiredAt !== null && record.lastOutcome !== null
        ? { slotAt: record.lastSlotAt, firedAt: record.lastFiredAt, outcome: record.lastOutcome }
        : null,
    canManage,
    ...(isStartRefused ? { startRefused: true } : {}),
  };
}

/**
 * `GET|PUT …/projects/:slug/schedule` (#1037, #633 slice 4): the project's scheduled start of a team run. The account
 * reads it (no job does); the owner writes it. Switching it on under a `subscription` access source needs the owner's
 * consent to unattended use (`acceptUnattendedRisk: true`), judged inside the write against the access source as it is
 * then (`SchedulesRepo.save`); without it the answer is 422 `schedule-consent-required` and nothing changes.
 */
export function createScheduleRoutes(): Hono<WorkerHonoEnv<ApiEnv>> {
  return new Hono<WorkerHonoEnv<ApiEnv>>()
    .get('/:slug/schedule', trackerAccess(`GET ${P}/schedule`), async (c) => scheduleResponse(c))
    .put(
      '/:slug/schedule',
      trackerAccess(`PUT ${P}/schedule`),
      writeLimit(SMALL_WRITE_MAX_BYTES),
      async (c) => saveSchedule(c),
    );
}

async function scheduleResponse(c: Context): Promise<Response> {
  const row = trackerProjectOfContext(c);
  const now = new Date();
  const [record, accessSource, isStartRefused] = await Promise.all([
    new SchedulesRepo(c.env.DB).find(row.slug),
    new TeamConfigRepo(c.env.DB).accessSourceOf(row.slug),
    new RunnerRefusedKindsRepo(c.env.DB).isBlocked(row.slug, 'orchestrate', now.toISOString()),
  ]);
  c.header('Cache-Control', 'no-store');
  return c.json(
    // No stored access source reads as `subscription`, as the team configuration resolves it.
    scheduleDtoOf(record, accessSource ?? 'subscription', canManageProject(c, row), now, isStartRefused),
  );
}

async function saveSchedule(c: Context): Promise<Response> {
  const row = trackerProjectOfContext(c);
  const input = checkScheduleInput(await jsonBody(c));
  if (!input.ok) {
    const extensions: Record<string, ProblemExtensionValue> = { field: input.field };
    return problem(c, {
      type: 'schedule-invalid',
      title: 'Invalid request',
      status: 422,
      detail: input.detail,
      extensions,
    });
  }
  const schedule = input.value;
  const repo = new SchedulesRepo(c.env.DB);
  const [before, accessSource] = await Promise.all([
    repo.find(row.slug),
    new TeamConfigRepo(c.env.DB).accessSourceOf(row.slug),
  ]);
  const source = accessSource ?? 'subscription';
  const was = before?.enabled ?? false;
  const at = new Date().toISOString();
  const outcome = await repo.save({
    projectSlug: row.slug,
    accountId: row.account_id,
    enabled: schedule.enabled,
    timezone: schedule.timezone,
    entries: schedule.entries,
    acceptUnattendedRisk: schedule.acceptUnattendedRisk,
    at,
    by: auditActorOf(c.get('identity')).actor,
    // AC 4: switching on is its own kind; `consent` is what the write stamps (a tick under api_key stamps nothing).
    audit: jobAuditOf(
      c,
      row.account_id,
      at,
      schedule.enabled && !was ? 'schedule.enabled' : 'schedule.changed',
      row.slug,
      {
        enabled: schedule.enabled,
        was,
        entries: schedule.entries.length,
        timezone: schedule.timezone,
        accessSource: source,
        consent: schedule.acceptUnattendedRisk && source === 'subscription',
      },
    ),
  });
  if (outcome === 'consent-required') {
    const extensions: Record<string, ProblemExtensionValue> = { field: 'acceptUnattendedRisk' };
    return problem(c, {
      type: 'schedule-consent-required',
      title: 'Consent required',
      status: 422,
      detail: 'Unattended runs on a Claude subscription need your consent before the schedule is switched on',
      extensions,
    });
  }
  c.get('logger').info('schedule saved', {
    slug: row.slug,
    enabled: schedule.enabled,
    entries: schedule.entries.length,
  });
  return scheduleResponse(c);
}
