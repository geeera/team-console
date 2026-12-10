import { isJobDto, type JobDto } from './job';
import {
  checkHeartbeatInput,
  checkJobWatch,
  isJobStallOutcome,
  isJobWatchDto,
  type JobWatchDto,
} from './job-watch';

describe('isJobStallOutcome (#1320 S2)', () => {
  it('knows nudged and escalated, and nothing else', () => {
    expect(isJobStallOutcome('nudged')).toBe(true);
    expect(isJobStallOutcome('escalated')).toBe(true);
    for (const other of ['none', 'Escalated', '', null, undefined, 1]) {
      expect(isJobStallOutcome(other)).toBe(false);
    }
  });
});

const WATCH: JobWatchDto = {
  v: 1,
  state: 'near-limit',
  contextTokens: 245_000,
  contextLimit: 300_000,
  sessions: 2,
  restarts: 1,
  nudges: 0,
  compactions: 0,
  silentForSeconds: null,
  at: '2026-12-09T10:00:00.000Z',
};

const JOB: JobDto = {
  id: '01M6YSNJ00000000000000J001',
  projectSlug: 'team-console',
  kind: 'task',
  role: 'dev',
  state: 'running',
  items: [12],
  priority: 1,
  requestedBy: 'owner',
  needsLocal: false,
  dispatch: 'pull',
  runnerId: '01M6YSNJ000000000000000R01',
  attempt: 1,
  maxMinutes: 90,
  createdAt: '2026-12-09T09:00:00.000Z',
  claimedAt: '2026-12-09T09:00:01.000Z',
  leaseUntil: '2026-12-09T09:05:00.000Z',
  startedAt: '2026-12-09T09:00:02.000Z',
  finishedAt: null,
  result: null,
};

describe('checkJobWatch', () => {
  it('accepts a report of numbers and enums', () => {
    expect(checkJobWatch(WATCH)).toEqual({ ok: true, value: WATCH });
    expect(isJobWatchDto({ ...WATCH, state: 'ok', silentForSeconds: 600 })).toBe(true);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['a string where a count belongs', { contextTokens: '245000' }, 'contextTokens'],
    ['a negative count', { restarts: -1 }, 'restarts'],
    ['a fractional count', { sessions: 1.5 }, 'sessions'],
    ['an unknown state', { state: 'thinking' }, 'state'],
    ['another version', { v: 2 }, 'v'],
    ['a free-text instant', { at: 'just now' }, 'at'],
    ['a string silence', { silentForSeconds: 'long' }, 'silentForSeconds'],
    ['a missing member', { compactions: undefined }, 'compactions'],
  ])('refuses %s, naming the field', (_label, change, field) => {
    const body = Object.fromEntries(
      Object.entries({ ...WATCH, ...change }).filter(([, value]) => value !== undefined),
    );
    expect(checkJobWatch(body)).toMatchObject({ ok: false, field });
  });

  it('refuses any member beyond the DTO, so no text rides along', () => {
    expect(checkJobWatch({ ...WATCH, note: 'handoff text' })).toMatchObject({ ok: false });
  });
});

describe('checkHeartbeatInput', () => {
  it('takes the empty body an older runner sends', () => {
    expect(checkHeartbeatInput({})).toEqual({ ok: true, value: {} });
  });

  it('takes a watch report', () => {
    expect(checkHeartbeatInput({ watch: WATCH })).toEqual({ ok: true, value: { watch: WATCH } });
  });

  it.each<[string, unknown, string]>([
    ['a body that is no object', [], 'body'],
    ['a watch that is no object', { watch: 'ok' }, 'watch'],
    ['a string member in the watch', { watch: { ...WATCH, restarts: 'one' } }, 'watch.restarts'],
    ['an unknown top-level member', { watch: WATCH, summary: 'x' }, 'body'],
  ])('refuses %s', (_label, body, field) => {
    expect(checkHeartbeatInput(body)).toMatchObject({ ok: false, field });
  });
});

describe('JobDto.watch', () => {
  it('accepts a job without it (an older API), with null and with a valid report', () => {
    expect(isJobDto(JOB)).toBe(true);
    expect(isJobDto({ ...JOB, watch: null })).toBe(true);
    expect(isJobDto({ ...JOB, watch: WATCH })).toBe(true);
  });

  it('refuses a job whose report is not a watch DTO', () => {
    expect(isJobDto({ ...JOB, watch: { ...WATCH, contextTokens: 'many' } })).toBe(false);
    expect(isJobDto({ ...JOB, watch: 'ok' })).toBe(false);
  });
});
