import { env } from 'cloudflare:test';
import type { RunnerLimitReadingDto, RunnerLimitsReportDto } from '@shared/contracts';
import { RunnerLimitsRepo, weeklyShareOf, type WeeklyReading } from './runner-limits.repo';

// #1326 S1 (migration 0066): the readings' only writer — dedupe inside the INSERT, retention, revoke and account rules.

let counter = 0;

function ulid(prefix: string): string {
  counter += 1;
  return `01M6YSNJ00000000${prefix}${String(counter).padStart(7, '0')}`;
}

async function seedRunner(account?: string): Promise<{ account: string; runner: string }> {
  const accountId = account ?? ulid('R6A');
  if (account === undefined) {
    await env.DB.prepare(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, ?2, 'A', ?3)`)
      .bind(accountId, `rl-${String(counter)}`, new Date().toISOString())
      .run();
  }
  const runner = ulid('R6R');
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, version, enrolled_at)
     VALUES (?1, ?2, 'mac', ?3, ?4, 'user', '0.1.0', ?5)`,
  )
    .bind(
      runner,
      accountId,
      JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: String(counter).padStart(43, 'l') }),
      JSON.stringify({ local: true, maxConcurrency: 1 }),
      new Date().toISOString(),
    )
    .run();
  return { account: accountId, runner };
}

const T0 = new Date('2026-12-10T12:00:00.000Z');
const plus = (ms: number): Date => new Date(T0.getTime() + ms);
const MINUTE = 60_000;
const RESET = '2026-12-10T17:00:00.000Z';

const reading = (patch: Partial<RunnerLimitReadingDto> = {}): RunnerLimitReadingDto => ({
  window: 'five_hour',
  status: 'allowed',
  utilization: 0.42,
  resetsAt: RESET,
  limiting: true,
  observedAt: T0.toISOString(),
  ...patch,
});
const report = (...readings: RunnerLimitReadingDto[]): RunnerLimitsReportDto => ({
  v: 1,
  signIn: 'subscription',
  readings,
});

const rowsOf = async (runner: string): Promise<number> =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM runner_limit_readings WHERE runner_id = ?1`)
    .bind(runner)
    .first<number>('n')) ?? 0;

describe('RunnerLimitsRepo', () => {
  const repo = new RunnerLimitsRepo(env.DB);

  it('writes one row per reading and answers the latest per window', async () => {
    const { account, runner } = await seedRunner();
    const seven = reading({ window: 'seven_day', utilization: null, resetsAt: null, limiting: false });
    expect(await repo.record(runner, account, report(reading(), seven), T0)).toBe(2);
    expect(await repo.latestOf(runner)).toEqual([reading(), seven]);
  });

  it('writes nothing for the same values within 5 minutes, and writes a change or the same values later', async () => {
    const { account, runner } = await seedRunner();
    await repo.record(runner, account, report(reading()), T0);
    // The same to the percent (0.4249 rounds as 0.42 does) a minute later: nothing.
    expect(
      await repo.record(
        runner,
        account,
        report(reading({ utilization: 0.4249, observedAt: plus(MINUTE).toISOString() })),
        plus(MINUTE),
      ),
    ).toBe(0);
    expect(await rowsOf(runner)).toBe(1);
    // A changed value, status, reset or limiting flag: written.
    for (const [index, patch] of [
      { utilization: 0.43 },
      { status: 'allowed_warning' as const },
      { resetsAt: '2026-12-10T18:00:00.000Z' },
      { limiting: false },
      { utilization: null },
    ].entries()) {
      const at = plus((index + 2) * MINUTE);
      expect(
        await repo.record(runner, account, report(reading({ ...patch, observedAt: at.toISOString() })), at),
      ).toBe(1);
    }
    // The latest again, past the dedupe window: written, so the age of a steady reading stays honest.
    const later = plus(20 * MINUTE);
    const latest = (await repo.latestOf(runner))[0] as RunnerLimitReadingDto;
    expect(
      await repo.record(runner, account, report({ ...latest, observedAt: later.toISOString() }), later),
    ).toBe(1);
    expect(await rowsOf(runner)).toBe(7);
  });

  it('stores observedAt no later than the server’s clock', async () => {
    const { account, runner } = await seedRunner();
    await repo.record(runner, account, report(reading({ observedAt: plus(3 * MINUTE).toISOString() })), T0);
    expect((await repo.latestOf(runner))[0]?.observedAt).toBe(T0.toISOString());
  });

  it('writes nothing for a revoked runner or another account’s runner', async () => {
    const { account, runner } = await seedRunner();
    const other = await seedRunner();
    expect(await repo.record(runner, other.account, report(reading()), T0)).toBe(0);
    await env.DB.prepare(`UPDATE runners SET revoked_at = ?2 WHERE id = ?1`)
      .bind(runner, T0.toISOString())
      .run();
    expect(await repo.record(runner, account, report(reading()), T0)).toBe(0);
    expect(await rowsOf(runner)).toBe(0);
  });

  it('refuses a row of another account by the schema (C9), whoever writes it', async () => {
    const { runner } = await seedRunner();
    const other = await seedRunner();
    await expect(
      env.DB.prepare(
        `INSERT INTO runner_limit_readings (runner_id, account_id, limit_window, status, limiting, observed_at, received_at)
         VALUES (?1, ?2, 'five_hour', 'allowed', 0, ?3, ?3)`,
      )
        .bind(runner, other.account, T0.toISOString())
        .run(),
    ).rejects.toThrow(/runner's account/);
  });

  it('deletes a runner’s readings when it is revoked, whichever statement revokes it', async () => {
    const { account, runner } = await seedRunner();
    const kept = await seedRunner(account);
    await repo.record(runner, account, report(reading()), T0);
    await repo.record(kept.runner, account, report(reading()), T0);
    await env.DB.prepare(`UPDATE runners SET revoked_at = ?2 WHERE id = ?1`)
      .bind(runner, T0.toISOString())
      .run();
    expect(await rowsOf(runner)).toBe(0);
    expect(await rowsOf(kept.runner)).toBe(1);
  });

  it('sweeps readings past the retention, then each runner’s beyond its cap', async () => {
    const { account, runner } = await seedRunner();
    const other = await seedRunner(account);
    const day = 24 * 60 * MINUTE;
    // Ten days of one reading a day (each value different, so each is written).
    for (let index = 0; index < 10; index += 1) {
      const at = plus(-index * day);
      await repo.record(
        runner,
        account,
        report(reading({ utilization: index / 100, resetsAt: null, observedAt: at.toISOString() })),
        at,
      );
    }
    for (let index = 0; index < 3; index += 1) {
      const at = plus(-index * MINUTE * 10);
      await repo.record(
        other.runner,
        account,
        report(reading({ utilization: index / 100, observedAt: at.toISOString() })),
        at,
      );
    }
    // Older than 8 days: day 9 goes (day 8, exactly 8 days old, stays); then each runner keeps its newest 2.
    // The sweep is table-wide: the other cases' runners lose their surplus too, so the count is a floor here.
    expect(await repo.sweep(T0, 8, 2)).toBeGreaterThanOrEqual(1 + 7 + 1);
    expect(await rowsOf(runner)).toBe(2);
    expect(await rowsOf(other.runner)).toBe(2);
    const latest = await repo.latestOf(runner);
    expect(latest[0]?.observedAt).toBe(T0.toISOString());
    await expect(repo.sweep(T0, 0, 1)).rejects.toThrow(/positive integers/);
  });
});

// #1562: a job's part of the weekly rise, kept on the job when it finishes.
describe('weeklyShareOf', () => {
  const WEEK = '2026-12-14T09:00:00.000Z';
  const at = (minute: number): string => plus(minute * MINUTE).toISOString();
  const weekly = (minute: number, utilization: number, resets_at: string | null = WEEK): WeeklyReading => ({
    utilization,
    resets_at,
    observed_at: at(minute),
  });
  const span = (from: number, to: number | null) => ({
    claimed_at: at(from),
    finished_at: to === null ? null : at(to),
  });

  it('gives a job alone on its runner the whole rise', () => {
    expect(
      weeklyShareOf(at(0), [weekly(0, 0.4), weekly(5, 0.41), weekly(9, 0.43)], [span(0, null)]),
    ).toBeCloseTo(0.03);
  });

  it('shares each rise out among the jobs live when it showed, so the parts add up', () => {
    const readings = [weekly(0, 0.4), weekly(5, 0.42), weekly(10, 0.46)];
    const first = span(0, 6);
    const second = span(4, null);
    // The first ended before the second rise.
    expect(weeklyShareOf(at(0), readings.slice(0, 2), [first, second])).toBeCloseTo(0.01);
    expect(weeklyShareOf(at(0), readings, [first, second])).toBeCloseTo(0.05);
  });

  it('knows no share without a reading or across a weekly reset, and a zero from a single reading', () => {
    expect(weeklyShareOf(at(0), [], [span(0, null)])).toBeNull();
    expect(weeklyShareOf(at(0), [weekly(0, 0.4), weekly(5, 0.01)], [span(0, null)])).toBeNull();
    expect(
      weeklyShareOf(at(0), [weekly(0, 0.01), weekly(5, 0.02, '2026-12-21T09:00:00.000Z')], [span(0, null)]),
    ).toBeNull();
    expect(weeklyShareOf(at(0), [weekly(0, 0.4)], [span(0, null)])).toBe(0);
  });

  it('knows no share when nothing says where the week stood at the claim', () => {
    expect(weeklyShareOf(at(0), [weekly(1, 0.35)], [span(0, null)])).toBeNull();
    expect(weeklyShareOf(at(0), [weekly(1, 0.35), weekly(9, 0.38)], [span(0, null)])).toBeNull();
    // A start older than the dedupe window needs a reading of the job's own.
    expect(weeklyShareOf(at(0), [weekly(-30, 0.3)], [span(0, null)])).toBeNull();
    expect(weeklyShareOf(at(0), [weekly(-30, 0.3), weekly(1, 0.35)], [span(0, null)])).toBeCloseTo(0.05);
  });

  it('stays within what the column takes when fractions add up past it', () => {
    const readings = Array.from({ length: 101 }, (_, index) => weekly(index, index / 10));
    expect(weeklyShareOf(at(0), readings, [span(0, null)])).toBeLessThanOrEqual(10);
  });

  it('reads one week through a reset instant that moves by seconds or is absent', () => {
    const readings = [weekly(0, 0.4), weekly(5, 0.41, '2026-12-14T09:00:07.000Z'), weekly(6, 0.42, null)];
    expect(weeklyShareOf(at(0), readings, [span(0, null)])).toBeCloseTo(0.02);
  });

  it('starts from the reading just before the claim and leaves other windows, runners and older rises out', async () => {
    const mine = await seedRunner();
    const other = await seedRunner();
    const repo = new RunnerLimitsRepo(env.DB);
    const record = (who: typeof mine, minute: number, patch: Partial<RunnerLimitReadingDto>) =>
      repo.record(
        who.runner,
        who.account,
        report(reading({ window: 'seven_day', resetsAt: WEEK, observedAt: at(minute), ...patch })),
        plus(minute * MINUTE),
      );
    await record(mine, -8, { utilization: 0.1 });
    await record(mine, -4, { utilization: 0.2 });
    await record(mine, -2, { utilization: 0.3 });
    await record(mine, 3, { utilization: 0.34 });
    await record(mine, 4, { window: 'five_hour', utilization: 0.9, resetsAt: RESET });
    await record(mine, 5, { utilization: null });
    await record(other, 4, { utilization: 0.8 });
    await record(mine, 20, { utilization: 0.6 });

    expect(await repo.weeklyShareOf(mine.runner, at(0), at(10))).toBeCloseTo(0.04);
    expect(await repo.weeklyShareOf(mine.runner, at(12), at(21))).toBeCloseTo(0.26);
    // No reading during the job, and the last one is not fresh; then nothing within the hour.
    expect(await repo.weeklyShareOf(mine.runner, at(30), at(40))).toBeNull();
    await record(mine, 100, { utilization: 0.7 });
    expect(await repo.weeklyShareOf(mine.runner, at(95), at(105))).toBeNull();
  });
});
