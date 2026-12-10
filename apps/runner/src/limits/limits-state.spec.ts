import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkRunnerLimitsReport, type RunnerLimitsReportDto } from '@shared/contracts';
import {
  JobLimits,
  limitResetOf,
  limitsKeyOf,
  limitsStateOf,
  sendableOf,
  shapeLoggerOnce,
  signInOf,
} from './limits-state';
import { rateLimitOf, type StreamRateLimit } from './rate-limit-event';

// #1326 S1: the runner's report folded from `rate_limit_event`s, pure.

// QA on #1398: one reading outside the contract's bounds refused the whole report, and every later one with it.
describe('sendable reports (QA regressions on #1398)', () => {
  const HOUR = 3_600_000;
  const seconds = (at: Date, hours: number): number => Math.floor((at.getTime() + hours * HOUR) / 1000);
  const start = new Date('2026-12-10T12:00:00.000Z');

  it('keeps an overage window resetting about 3 weeks ahead, without its reset, and the rest intact', () => {
    let now = start;
    const limits = new JobLimits('subscription', () => now);
    limits.observe(
      rateLimitOf({
        rate_limit_info: {
          status: 'allowed',
          rateLimitType: 'five_hour',
          resetsAt: seconds(start, 3),
          utilization: 0.4,
          unifiedWindows: {
            five_hour: { status: 'allowed', utilization: 0.4, resetsAt: seconds(start, 3) },
            seven_day_overage_included: {
              status: 'allowed',
              utilization: 0.1,
              resetsAt: seconds(start, 21 * 24),
            },
          },
        },
      }) as StreamRateLimit,
    );
    const sent = limits.pending() as RunnerLimitsReportDto;
    expect(checkRunnerLimitsReport(sent, now)).toMatchObject({ ok: true });
    expect(sent.readings).toEqual([
      expect.objectContaining({
        window: 'five_hour',
        resetsAt: new Date(seconds(start, 3) * 1000).toISOString(),
      }),
      expect.objectContaining({
        window: 'seven_day_overage_included',
        status: 'allowed',
        utilization: 0.1,
        resetsAt: null,
      }),
    ]);
    limits.flushed(sent);
    // Later changes still go: the odd window never blocks them.
    now = new Date(start.getTime() + HOUR);
    expect(
      limits.observe(
        rateLimitOf({
          rate_limit_info: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.8 },
        }) as StreamRateLimit,
      ),
    ).toBe(true);
    expect(checkRunnerLimitsReport(limits.pending(), now)).toMatchObject({ ok: true });
  });

  it('drops a window whose reset passed more than an hour ago when the limiting window switches (status only)', () => {
    let now = start;
    const limits = new JobLimits('subscription', () => now);
    limits.observe(
      rateLimitOf({
        rate_limit_info: {
          status: 'allowed_warning',
          rateLimitType: 'five_hour',
          resetsAt: seconds(start, 1),
        },
      }) as StreamRateLimit,
    );
    limits.flushed(limits.pending() as RunnerLimitsReportDto);
    // Two and a half hours later: five_hour reset 1.5 h ago, and seven_day is now the limiting window.
    now = new Date(start.getTime() + 2.5 * HOUR);
    expect(
      limits.observe(
        rateLimitOf({
          rate_limit_info: {
            status: 'allowed_warning',
            rateLimitType: 'seven_day',
            resetsAt: seconds(start, 48),
          },
        }) as StreamRateLimit,
      ),
    ).toBe(true);
    const sent = limits.pending() as RunnerLimitsReportDto;
    expect(checkRunnerLimitsReport(sent, now)).toMatchObject({ ok: true });
    expect(sent.readings.map((reading) => reading.window)).toEqual(['seven_day']);
  });

  it('nulls a percentage out of range and drops a reading older than the contract admits', () => {
    const report: RunnerLimitsReportDto = {
      v: 1,
      signIn: 'subscription',
      readings: [
        {
          window: 'five_hour',
          status: 'allowed',
          utilization: 12,
          resetsAt: null,
          limiting: true,
          observedAt: start.toISOString(),
        },
        {
          window: 'seven_day',
          status: 'allowed',
          utilization: 0.2,
          resetsAt: null,
          limiting: false,
          observedAt: new Date(start.getTime() - 25 * HOUR).toISOString(),
        },
      ],
    };
    expect(sendableOf(report, start).readings).toEqual([
      expect.objectContaining({ window: 'five_hour', utilization: null }),
    ]);
  });
});

const T1 = new Date('2026-12-10T12:00:00.000Z');
const T2 = new Date('2026-12-10T12:05:00.000Z');
const R5 = '2026-12-10T17:00:00.000Z';
const R7 = '2026-12-14T00:00:00.000Z';

const event = (patch: Partial<StreamRateLimit>): StreamRateLimit => ({
  status: null,
  resetsAt: null,
  rateLimitType: null,
  utilization: null,
  windows: [],
  unknown: 0,
  shape: '',
  ...patch,
});

const UNIFIED = event({
  status: 'allowed',
  resetsAt: R5,
  rateLimitType: 'five_hour',
  utilization: 0.42,
  windows: [
    { window: 'five_hour', status: 'allowed', utilization: 0.42, resetsAt: R5 },
    { window: 'seven_day', status: 'allowed', utilization: 0.3, resetsAt: R7 },
  ],
});

describe('limitsStateOf', () => {
  it('keeps one reading per window, marks the limiting one, and passes the contract', () => {
    const report = limitsStateOf(null, UNIFIED, 'subscription', T1);
    expect(report).toEqual({
      v: 1,
      signIn: 'subscription',
      readings: [
        {
          window: 'five_hour',
          status: 'allowed',
          utilization: 0.42,
          resetsAt: R5,
          limiting: true,
          observedAt: T1.toISOString(),
        },
        {
          window: 'seven_day',
          status: 'allowed',
          utilization: 0.3,
          resetsAt: R7,
          limiting: false,
          observedAt: T1.toISOString(),
        },
      ],
    });
    expect(checkRunnerLimitsReport(report, T1).ok).toBe(true);
  });

  it('replaces a window with its latest reading and keeps the others', () => {
    const first = limitsStateOf(null, UNIFIED, 'subscription', T1);
    const next = limitsStateOf(
      first,
      event({ status: 'allowed_warning', resetsAt: R5, rateLimitType: 'five_hour', utilization: 0.81 }),
      'subscription',
      T2,
    );
    expect(next.readings).toEqual([
      {
        window: 'five_hour',
        status: 'allowed_warning',
        utilization: 0.81,
        resetsAt: R5,
        limiting: true,
        observedAt: T2.toISOString(),
      },
      first.readings[1],
    ]);
  });

  it('gives a per-model window the top-level percentage only while it limits', () => {
    const opus = limitsStateOf(
      null,
      event({ status: 'allowed_warning', resetsAt: R7, rateLimitType: 'seven_day_opus', utilization: 0.9 }),
      'subscription',
      T1,
    );
    expect(opus.readings).toEqual([
      expect.objectContaining({ window: 'seven_day_opus', utilization: 0.9, limiting: true }),
    ]);
    const after = limitsStateOf(opus, UNIFIED, 'subscription', T2);
    expect(after.readings).toEqual([
      expect.objectContaining({ window: 'five_hour', limiting: true }),
      expect.objectContaining({ window: 'seven_day', limiting: false }),
      expect.objectContaining({
        window: 'seven_day_opus',
        status: 'allowed_warning',
        utilization: null,
        limiting: false,
      }),
    ]);
    expect(after.readings.filter((reading) => reading.limiting)).toHaveLength(1);
  });

  it('borrows the unified percentage and reset when the top level has none (status only)', () => {
    const report = limitsStateOf(
      null,
      event({
        status: 'allowed',
        rateLimitType: 'seven_day',
        windows: [{ window: 'seven_day', status: 'allowed', utilization: 0.55, resetsAt: R7 }],
      }),
      'subscription',
      T1,
    );
    expect(report.readings).toEqual([
      expect.objectContaining({ window: 'seven_day', utilization: 0.55, resetsAt: R7, limiting: true }),
    ]);
  });

  it('ignores an event with no usable part', () => {
    const first = limitsStateOf(null, UNIFIED, 'subscription', T1);
    expect(limitsStateOf(first, event({ unknown: 2 }), 'subscription', T2)).toEqual(first);
    expect(limitsStateOf(null, event({ rateLimitType: 'five_hour' }), 'subscription', T1).readings).toEqual(
      [],
    );
  });
});

describe('JobLimits', () => {
  it('reports a change once, nothing for the same values later, and again after a change', () => {
    let now = T1;
    const limits = new JobLimits('subscription', () => now);
    expect(limits.pending()).toBeUndefined();
    expect(limits.observe(UNIFIED)).toBe(true);
    const sent = limits.pending() as RunnerLimitsReportDto;
    limits.flushed(sent);
    expect(limits.pending()).toBeUndefined();
    now = T2;
    // The same values at a later time say nothing new.
    expect(limits.observe(UNIFIED)).toBe(false);
    expect(
      limits.observe(event({ status: 'rejected', resetsAt: R5, rateLimitType: 'five_hour', utilization: 1 })),
    ).toBe(true);
    expect(limits.pending()?.readings[0]).toMatchObject({ status: 'rejected', utilization: 1 });
  });

  it('counts dropped enum values', () => {
    const limits = new JobLimits('subscription', () => T1);
    limits.observe(event({ unknown: 2 }));
    limits.observe(event({ unknown: 1 }));
    expect(limits.unknownCount()).toBe(3);
  });
});

describe('limitResetOf', () => {
  it('waits for the latest reset among rejected windows, and for nothing without one', () => {
    const report = (
      statuses: readonly ['five_hour' | 'seven_day', 'allowed' | 'rejected', string | null][],
    ): RunnerLimitsReportDto => ({
      v: 1,
      signIn: 'subscription',
      readings: statuses.map(([window, status, resetsAt]) => ({
        window,
        status,
        utilization: null,
        resetsAt,
        limiting: false,
        observedAt: T1.toISOString(),
      })),
    });
    expect(limitResetOf(null)).toBeNull();
    expect(limitResetOf(report([['five_hour', 'allowed', R5]]))).toBeNull();
    expect(limitResetOf(report([['five_hour', 'rejected', null]]))).toBeNull();
    expect(limitResetOf(report([['five_hour', 'rejected', R5]]))).toEqual(new Date(R5));
    expect(
      limitResetOf(
        report([
          ['five_hour', 'rejected', R5],
          ['seven_day', 'rejected', R7],
        ]),
      ),
    ).toEqual(new Date(R7));
  });
});

describe('signInOf', () => {
  it('maps a credential kind to the sign-in enum, never echoing it', () => {
    expect(signInOf(undefined)).toBe('subscription');
    expect(signInOf('setup-token')).toBe('subscription');
    expect(signInOf('claude-config-dir')).toBe('subscription');
    expect(signInOf('api-key')).toBe('api_key');
    expect(signInOf('something-new')).toBe('unknown');
  });
});

describe('shapeLoggerOnce', () => {
  it('logs the first event’s shape once per logger, and no value', () => {
    const lines: string[] = [];
    const logShape = shapeLoggerOnce();
    logShape(event({ shape: 'status:string utilization:number', utilization: 0.97 }), (text) =>
      lines.push(text),
    );
    logShape(event({ shape: 'other:string' }), (text) => lines.push(text));
    expect(lines).toEqual(['debug: first rate_limit_event shape: status:string utilization:number']);
    expect(lines.join()).not.toContain('0.97');
  });
});

describe('the limits module (sentinel)', () => {
  it('reads the stream alone: nothing imports the credential, the env or a config file', () => {
    for (const file of ['limits-state.ts', 'rate-limit-event.ts']) {
      const source = readFileSync(join(import.meta.dirname, file), 'utf8');
      const imports = [...source.matchAll(/from '([^']+)'/g)].map((match) => match[1]);
      expect(imports.every((path) => path === '@shared/contracts' || path?.startsWith('./'))).toBe(true);
      expect(source).not.toMatch(/\.claude\.json|readFile|process\.env/);
    }
  });
});

describe('limitsKeyOf', () => {
  it('ignores the clock', () => {
    expect(limitsKeyOf(limitsStateOf(null, UNIFIED, 'subscription', T1))).toBe(
      limitsKeyOf(limitsStateOf(null, UNIFIED, 'subscription', T2)),
    );
  });
});
