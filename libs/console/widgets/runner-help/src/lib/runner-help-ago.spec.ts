import { agoOf } from './runner-help-ago';

const NOW = Date.UTC(2026, 11, 23, 12, 0);
const before = (ms: number): string => new Date(NOW - ms).toISOString();

describe('agoOf (#1552)', () => {
  it('says minutes under an hour, hours under a day, then days', () => {
    expect(agoOf(before(5 * 60_000), NOW, 'en')).toBe('5 minutes ago');
    expect(agoOf(before(3 * 3_600_000), NOW, 'en')).toBe('3 hours ago');
    expect(agoOf(before(2 * 86_400_000), NOW, 'en')).toBe('2 days ago');
    expect(agoOf(before(5 * 60_000), NOW, 'ru')).toBe('5 минут назад');
  });

  it('reads a moment in the future as now, and an unreadable one as nothing', () => {
    expect(agoOf(before(-60_000), NOW, 'en')).toBe('this minute');
    expect(agoOf('soon', NOW, 'en')).toBe('');
  });
});
