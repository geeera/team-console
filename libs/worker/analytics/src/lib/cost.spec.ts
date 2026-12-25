import { runCostOf, runnerSpendOf } from './cost';

describe('runCostOf', () => {
  it('sums roles into a total and the build and check families', () => {
    const cost = runCostOf(
      [
        { role: 'dev', usd: 6.1, jobs: 3, missing: 0, running: 0 },
        { role: 'dev-heavy', usd: 3, jobs: 1, missing: 0, running: 1 },
        { role: 'qa', usd: 2.2, jobs: 2, missing: 1, running: 0 },
        { role: 'reviewer', usd: 1.1, jobs: 1, missing: 0, running: 0 },
        { role: 'pm', usd: 0.5, jobs: 1, missing: 0, running: 0 },
      ],
      'subscription',
    );
    expect(cost).toEqual({
      usd: 12.9,
      jobs: 8,
      missing: 1,
      running: 1,
      byFamily: { build: 9.1, check: 3.3 },
      pricing: 'api-estimate',
      detail: null,
    });
  });

  it('reads an API-key project as money paid, and nothing as zero', () => {
    expect(runCostOf([], 'api_key')).toEqual({
      usd: 0,
      jobs: 0,
      missing: 0,
      running: 0,
      byFamily: { build: 0, check: 0 },
      pricing: 'api',
      detail: null,
    });
  });
});

describe('runnerSpendOf', () => {
  const days = [
    '2026-12-04T21:00:00.000Z',
    '2026-12-05T21:00:00.000Z',
    '2026-12-06T21:00:00.000Z',
    '2026-12-07T21:00:00.000Z',
    '2026-12-08T21:00:00.000Z',
    '2026-12-09T21:00:00.000Z',
    '2026-12-10T21:00:00.000Z',
  ];

  it('puts each cost in its local day, the week and the month', () => {
    const spend = runnerSpendOf(
      [
        { runnerId: 'r', finishedAt: '2026-11-30T21:30:00.000Z', usd: 50 },
        { runnerId: 'r', finishedAt: '2026-12-05T10:00:00.000Z', usd: 1.25 },
        { runnerId: 'r', finishedAt: '2026-12-10T22:00:00.000Z', usd: 4.1 },
      ],
      days,
      '2026-11-30T21:00:00.000Z',
    );
    expect(spend.today).toBe(4.1);
    expect(spend.week).toBe(5.35);
    expect(spend.month).toBe(55.35);
    expect(spend.days.map((day) => day.usd)).toEqual([1.25, 0, 0, 0, 0, 0, 4.1]);
  });
});
