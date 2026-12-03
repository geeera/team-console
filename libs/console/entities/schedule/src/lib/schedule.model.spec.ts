import { needsConsent, scheduleLineOf } from './schedule.model';
import { scheduleFixture } from './schedule.fixture';

describe('scheduleLineOf', () => {
  it('says nothing for a schedule that is off', () => {
    expect(scheduleLineOf(scheduleFixture({ enabled: false }))).toBeNull();
  });

  it('names the next start while nothing was skipped', () => {
    expect(scheduleLineOf(scheduleFixture())).toEqual({ kind: 'next', at: '2026-12-03T21:15:00.000Z' });
    const started = {
      slotAt: '2026-12-02T21:15:00.000Z',
      firedAt: '2026-12-02T21:16:00.000Z',
      outcome: 'started' as const,
    };
    expect(scheduleLineOf(scheduleFixture({ last: started }))?.kind).toBe('next');
  });

  it('names the last skip and its reason before the next start', () => {
    const last = {
      slotAt: '2026-12-02T21:15:00.000Z',
      firedAt: '2026-12-02T21:16:00.000Z',
      outcome: 'paused' as const,
    };
    expect(scheduleLineOf(scheduleFixture({ last }))).toEqual({
      kind: 'skipped',
      at: '2026-12-02T21:15:00.000Z',
      outcome: 'paused',
    });
  });
});

describe('needsConsent', () => {
  it('asks only to switch on under a subscription without a held consent', () => {
    const subscription = scheduleFixture({ accessSource: 'subscription', enabled: false });
    expect(needsConsent(subscription, true)).toBe(true);
    expect(needsConsent(subscription, false)).toBe(false);
    expect(needsConsent(scheduleFixture({ accessSource: 'api_key', enabled: false }), true)).toBe(false);
    const consented = scheduleFixture({
      accessSource: 'subscription',
      acceptedRiskAt: '2026-12-01T00:00:00.000Z',
    });
    expect(needsConsent(consented, true)).toBe(false);
  });
});
