import { shadowWindowOf, type ShadowNoticeRecord } from './gate-readiness.repo';

const NOW = '2026-12-20T12:00:00.000Z';
const day = (n: number): string => `2026-12-${String(n).padStart(2, '0')}T12:00:00.000Z`;
const agree = (pr: number, at: string, merged = true): ShadowNoticeRecord => ({
  at,
  pr,
  agree: true,
  keys: [],
  merged,
});

describe('shadowWindowOf (owner decision D1 (a))', () => {
  it('has no window without a notice', () => {
    expect(shadowWindowOf([], NOW, 10, 7)).toEqual({
      since: null,
      mergedPrs: 0,
      days: 0,
      lastMismatch: null,
      met: false,
    });
  });

  it('needs both the merged pull requests and the days, whichever comes later', () => {
    const tenInTwoDays = Array.from({ length: 10 }, (_, i) => agree(i + 1, day(18)));
    expect(shadowWindowOf(tenInTwoDays, NOW, 10, 7)).toMatchObject({ mergedPrs: 10, days: 2, met: false });
    const nineOverTwelveDays = Array.from({ length: 9 }, (_, i) => agree(i + 1, day(8 + i)));
    expect(shadowWindowOf(nineOverTwelveDays, NOW, 10, 7)).toMatchObject({
      mergedPrs: 9,
      days: 12,
      met: false,
    });
    expect(shadowWindowOf([...nineOverTwelveDays, agree(10, day(19))], NOW, 10, 7)).toMatchObject({
      since: day(8),
      mergedPrs: 10,
      met: true,
    });
  });

  it('counts a pull request compared twice once, and one not merged not at all', () => {
    const notices = [agree(1, day(1)), agree(1, day(2)), agree(2, day(3), false)];
    expect(shadowWindowOf(notices, NOW, 10, 7).mergedPrs).toBe(1);
  });

  it('restarts at the latest mismatch and names it', () => {
    const mismatch: ShadowNoticeRecord = { at: day(10), pr: 4, agree: false, keys: ['ci'], merged: true };
    const window = shadowWindowOf([agree(1, day(1)), mismatch, agree(5, day(15))], NOW, 10, 7);
    expect(window).toEqual({
      since: day(15),
      mergedPrs: 1,
      days: 5,
      lastMismatch: { pr: 4, at: day(10), keys: ['ci'] },
      met: false,
    });
    expect(shadowWindowOf([agree(1, day(1)), mismatch], NOW, 10, 7).since).toBeNull();
  });
});
