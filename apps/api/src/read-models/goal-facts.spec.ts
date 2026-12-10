import { isFreezeDay } from './goal-facts';

// #1324: the plugin's `calendar.freeze_window`: from demo − freeze_days through demo day.
describe('isFreezeDay', () => {
  it('is on from the cut through the demo day, and off around it', () => {
    expect(isFreezeDay('2026-12-16', 2, '2026-12-13')).toBe(false);
    expect(isFreezeDay('2026-12-16', 2, '2026-12-14')).toBe(true);
    expect(isFreezeDay('2026-12-16', 2, '2026-12-16')).toBe(true);
    expect(isFreezeDay('2026-12-16', 2, '2026-12-17')).toBe(false);
  });

  it('is off without a demo day', () => {
    expect(isFreezeDay(null, 2, '2026-12-16')).toBe(false);
  });
});
