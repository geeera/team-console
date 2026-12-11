import {
  accountLimitsFixture,
  limitReadingFixture,
  subscriptionRunnerFixture,
} from './runner-limits.fixture';
import {
  cardToneOf,
  heroOf,
  idleSinceOf,
  limitCardKindOf,
  resetWordingOf,
  runnerLimitLineOf,
  runnerTakesOf,
  trendTableOf,
  windowRowsOf,
  windowStateOf,
} from './runner-limits.model';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const hoursFromNow = (hours: number): string => new Date(NOW.getTime() + hours * 3_600_000).toISOString();

describe('windowStateOf (UX §5.3)', () => {
  it.each([
    ['known', { status: 'allowed', utilization: 0.62 }, 62, 'accent'],
    ['warning', { status: 'allowed_warning', utilization: 0.81 }, 81, 'warning'],
    ['rejected', { status: 'rejected', utilization: 1.04 }, 104, 'danger'],
  ] as const)('%s: the reported percentage, rounded down, and its tone', (state, patch, percent, tone) => {
    const row = windowStateOf('five_hour', limitReadingFixture(NOW, patch), true, NOW);
    expect(row).toMatchObject({ state, percent, tone, resetsAt: hoursFromNow(3) });
  });

  it('status-only: the limiting window with no percentage carries its status and no number', () => {
    const reading = limitReadingFixture(NOW, {
      utilization: null,
      status: 'allowed_warning',
      limiting: true,
    });
    expect(windowStateOf('five_hour', reading, true, NOW)).toMatchObject({
      state: 'status-only',
      percent: null,
      status: 'allowed_warning',
      tone: null,
    });
  });

  it('not-limiting: a window Claude says nothing of while another reading exists', () => {
    expect(windowStateOf('seven_day', undefined, true, NOW).state).toBe('not-limiting');
    const quiet = limitReadingFixture(NOW, { window: 'seven_day', utilization: null, limiting: false });
    expect(windowStateOf('seven_day', quiet, true, NOW)).toMatchObject({
      state: 'not-limiting',
      status: null,
    });
  });

  it('unknown: no reading at all yet', () => {
    expect(windowStateOf('five_hour', undefined, false, NOW)).toMatchObject({ state: 'unknown', tone: null });
  });

  it('stale: a reading from before its reset counts as unknown, with the passed reset named', () => {
    const old = limitReadingFixture(NOW, { resetsAt: hoursFromNow(-1), observedAt: hoursFromNow(-3) });
    expect(windowStateOf('five_hour', old, true, NOW)).toMatchObject({
      state: 'stale',
      percent: null,
      status: null,
      resetsAt: hoursFromNow(-1),
    });
  });

  it('old but valid: still shown, and the card says the runner has been idle', () => {
    const old = limitReadingFixture(NOW, { observedAt: hoursFromNow(-2) });
    const row = windowStateOf('five_hour', old, true, NOW);
    expect(row.state).toBe('known');
    expect(idleSinceOf([row], NOW)).toBe(hoursFromNow(-2));
    expect(idleSinceOf([windowStateOf('five_hour', limitReadingFixture(NOW), true, NOW)], NOW)).toBeNull();
  });
});

describe('limitCardKindOf', () => {
  it('names the API-key card, the below-version card and the windows card', () => {
    expect(limitCardKindOf(subscriptionRunnerFixture(NOW, { signIn: 'api_key' }))).toBe('api-key');
    expect(limitCardKindOf(subscriptionRunnerFixture(NOW, { reports: false, windows: [] }))).toBe(
      'below-version',
    );
    expect(limitCardKindOf(subscriptionRunnerFixture(NOW))).toBe('windows');
  });
});

describe('windowRowsOf', () => {
  it('always lists 5 hours and the week, other windows only when reported', () => {
    const plain = subscriptionRunnerFixture(NOW, { windows: [] });
    expect(windowRowsOf(plain, NOW).map((row) => [row.window, row.state])).toEqual([
      ['five_hour', 'unknown'],
      ['seven_day', 'unknown'],
    ]);
    const opus = subscriptionRunnerFixture(NOW, {
      windows: [
        limitReadingFixture(NOW, { window: 'seven_day_opus', utilization: null, status: 'rejected' }),
      ],
    });
    expect(windowRowsOf(opus, NOW).map((row) => [row.window, row.state])).toEqual([
      ['five_hour', 'not-limiting'],
      ['seven_day', 'not-limiting'],
      ['seven_day_opus', 'status-only'],
    ]);
    expect(cardToneOf(windowRowsOf(opus, NOW))).toBe('danger');
  });
});

describe('runnerTakesOf', () => {
  it('takes the smaller of the rule and the runner, nothing while offline or paused', () => {
    expect(runnerTakesOf(subscriptionRunnerFixture(NOW))).toEqual({ kind: 'up-to', sessions: 2, running: 1 });
    expect(runnerTakesOf(subscriptionRunnerFixture(NOW, { maxConcurrency: 1 }))).toMatchObject({
      sessions: 1,
    });
    expect(runnerTakesOf(subscriptionRunnerFixture(NOW, { presence: 'paused' }))).toEqual({
      kind: 'nothing',
      why: 'paused',
    });
  });
});

describe('heroOf', () => {
  it('names the cap, its source, the held count and the runner of the next reset', () => {
    expect(heroOf(accountLimitsFixture(NOW))).toEqual({
      cap: 2,
      isWait: false,
      source: 'policy',
      running: 1,
      held: 3,
      nextReset: { at: hoursFromNow(3), window: 'five_hour', runner: 'mac-mini' },
    });
  });

  it('reads a rule cap of 0 as «ждать сброса» and an unknown reset as none', () => {
    const limits = accountLimitsFixture(NOW, {
      now: { cap: 0, source: 'policy', running: 0, held: 2, nextReset: null },
    });
    expect(heroOf(limits)).toMatchObject({ cap: 0, isWait: true, nextReset: null });
  });
});

describe('trendTableOf', () => {
  it('keeps a day without data as a gap and summarises the peak and the weekly rise', () => {
    const table = trendTableOf(subscriptionRunnerFixture(NOW).trend);
    expect(table.rows[2]).toMatchObject({ fiveHour: null, sevenDay: null, worst: null });
    expect(table.hasPercent).toBe(true);
    expect(table.peak?.percent).toBe(96);
    expect(table.week).toEqual({ from: 31, to: 58 });
  });

  it('marks a week of statuses without percentages', () => {
    const table = trendTableOf([
      { from: NOW.toISOString(), fiveHour: null, sevenDay: null, worst: 'rejected' },
    ]);
    expect(table).toMatchObject({ hasPercent: false, hasStatusOnly: true, peak: null, week: null });
  });
});

describe('resetWordingOf', () => {
  it('reads today, within six days, and later', () => {
    const noon = new Date(2026, 11, 11, 12, 0);
    expect(resetWordingOf(new Date(2026, 11, 11, 18, 0).toISOString(), noon)).toBe('today');
    expect(resetWordingOf(new Date(2026, 11, 14, 9, 0).toISOString(), noon)).toBe('weekday');
    expect(resetWordingOf(new Date(2026, 11, 20, 9, 0).toISOString(), noon)).toBe('date');
  });
});

describe('runnerLimitLineOf', () => {
  it('names the busiest reported window, else the limiting status, never an API-key runner', () => {
    expect(runnerLimitLineOf(subscriptionRunnerFixture(NOW), NOW)).toMatchObject({
      window: 'five_hour',
      percent: 62,
    });
    const statusOnly = subscriptionRunnerFixture(NOW, {
      windows: [limitReadingFixture(NOW, { utilization: null, status: 'rejected' })],
    });
    expect(runnerLimitLineOf(statusOnly, NOW)).toMatchObject({ state: 'status-only', status: 'rejected' });
    expect(runnerLimitLineOf(subscriptionRunnerFixture(NOW, { windows: [] }), NOW)).toBeNull();
    expect(runnerLimitLineOf(subscriptionRunnerFixture(NOW, { signIn: 'api_key' }), NOW)).toBeNull();
  });
});
