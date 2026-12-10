import { env } from 'cloudflare:test';
import type { RunnerLimitReadingDto } from '@shared/contracts';
import { RunnerLimitsRepo, trendDaysOf } from './runner-limits.repo';

// #1326 S2: the account-wide reads of «Лимиты» — the newest reading per runner and window, the 7-day trend, the live
// job counts.

let counter = 0;

function ulid(prefix: string): string {
  counter += 1;
  return `01M6YSNJ00000000${prefix}${String(counter).padStart(7, '0')}`;
}

async function seedAccount(): Promise<string> {
  const id = ulid('S2A');
  await env.DB.prepare(`INSERT INTO accounts (id, slug, name, created_at) VALUES (?1, ?2, 'A', ?3)`)
    .bind(id, `s2-${String(counter)}`, new Date().toISOString())
    .run();
  return id;
}

async function seedRunner(account: string): Promise<string> {
  const runner = ulid('S2R');
  await env.DB.prepare(
    `INSERT INTO runners (id, account_id, name, public_key_jwk, capabilities, isolation, version, enrolled_at)
     VALUES (?1, ?2, 'mac', ?3, ?4, 'user', '0.3.0', ?5)`,
  )
    .bind(
      runner,
      account,
      JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: String(counter).padStart(43, 's') }),
      JSON.stringify({ local: true, maxConcurrency: 2 }),
      new Date().toISOString(),
    )
    .run();
  return runner;
}

const reading = (patch: Partial<RunnerLimitReadingDto> = {}): RunnerLimitReadingDto => ({
  window: 'five_hour',
  status: 'allowed',
  utilization: 0.4,
  resetsAt: '2026-12-11T17:00:00.000Z',
  limiting: true,
  observedAt: '2026-12-11T10:00:00.000Z',
  ...patch,
});

const NOW = new Date('2026-12-11T12:00:00.000Z');

describe('RunnerLimitsRepo account reads', () => {
  it('answers the newest reading of each window of each runner of the account, and no other account’s', async () => {
    const repo = new RunnerLimitsRepo(env.DB);
    const account = await seedAccount();
    const [first, second] = [await seedRunner(account), await seedRunner(account)];
    const otherAccount = await seedAccount();
    const other = await seedRunner(otherAccount);
    await repo.record(first, account, { v: 1, signIn: 'subscription', readings: [reading()] }, NOW);
    await repo.record(
      first,
      account,
      {
        v: 1,
        signIn: 'subscription',
        readings: [
          reading({ utilization: 0.62, observedAt: '2026-12-11T11:00:00.000Z' }),
          reading({
            window: 'seven_day',
            utilization: 0.3,
            limiting: false,
            observedAt: '2026-12-11T11:00:00.000Z',
          }),
        ],
      },
      NOW,
    );
    await repo.record(
      second,
      account,
      { v: 1, signIn: 'subscription', readings: [reading({ status: 'rejected' })] },
      NOW,
    );
    await repo.record(other, otherAccount, { v: 1, signIn: 'subscription', readings: [reading()] }, NOW);

    const latest = await repo.latestOfAccount(account);
    expect([...latest.keys()].sort()).toEqual([first, second].sort());
    expect(latest.get(first)?.map((row) => [row.window, row.utilization])).toEqual([
      ['five_hour', 0.62],
      ['seven_day', 0.3],
    ]);
    expect(latest.get(second)?.[0]?.status).toBe('rejected');
  });

  it('builds the trend from the readings of the days asked', async () => {
    const repo = new RunnerLimitsRepo(env.DB);
    const account = await seedAccount();
    const runner = await seedRunner(account);
    await repo.record(
      runner,
      account,
      { v: 1, signIn: 'subscription', readings: [reading({ utilization: 0.2 })] },
      NOW,
    );
    await repo.record(
      runner,
      account,
      {
        v: 1,
        signIn: 'subscription',
        readings: [
          reading({ utilization: 0.7, status: 'allowed_warning', observedAt: '2026-12-11T11:30:00.000Z' }),
        ],
      },
      NOW,
    );
    const trend = await repo.trendOf(account, ['2026-12-10T00:00:00.000Z', '2026-12-11T00:00:00.000Z']);
    expect(trend.get(runner)).toEqual([
      { from: '2026-12-10T00:00:00.000Z', fiveHour: null, sevenDay: null, worst: null },
      { from: '2026-12-11T00:00:00.000Z', fiveHour: 0.7, sevenDay: null, worst: 'allowed_warning' },
    ]);
  });

  it('counts live jobs by runner and the queued pull jobs', async () => {
    const repo = new RunnerLimitsRepo(env.DB);
    const account = await seedAccount();
    expect(await repo.liveJobsOf(account)).toEqual({ running: new Map(), total: 0, queued: 0 });
  });
});

describe('trendDaysOf', () => {
  const days = ['2026-12-09T21:00:00.000Z', '2026-12-10T21:00:00.000Z'];

  it('keeps each window’s daily peak and the worst status, and leaves a day without data as a gap', () => {
    const trend = trendDaysOf(
      [
        {
          runner_id: 'r',
          limit_window: 'five_hour',
          status: 'allowed',
          utilization: 0.3,
          observed_at: '2026-12-10T22:00:00.000Z',
        },
        {
          runner_id: 'r',
          limit_window: 'five_hour',
          status: 'rejected',
          utilization: 1,
          observed_at: '2026-12-10T23:00:00.000Z',
        },
        {
          runner_id: 'r',
          limit_window: 'seven_day',
          status: 'allowed',
          utilization: 0.5,
          observed_at: '2026-12-11T01:00:00.000Z',
        },
        {
          runner_id: 'r',
          limit_window: 'seven_day',
          status: 'allowed',
          utilization: 0.4,
          observed_at: '2026-12-11T02:00:00.000Z',
        },
        {
          runner_id: 'r',
          limit_window: 'five_hour',
          status: 'allowed',
          utilization: 0.1,
          observed_at: '2026-12-09T20:00:00.000Z',
        },
      ],
      days,
    );
    expect(trend.get('r')).toEqual([
      { from: days[0], fiveHour: null, sevenDay: null, worst: null },
      { from: days[1], fiveHour: 1, sevenDay: 0.5, worst: 'rejected' },
    ]);
  });
});
