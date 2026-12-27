import { localWhenOf } from './local-when';

describe('localWhenOf (#1700)', () => {
  const translate = (key: string, params: Record<string, string>): string =>
    [key, params['day'], params['time']].filter((part) => part !== undefined).join('|');
  const when = (at: Date): string => localWhenOf(at.toISOString(), 'ru', translate);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 27, 0, 10));
  });

  afterEach(() => vi.useRealTimers());

  it('names today and yesterday by the reader’s own midnight', () => {
    expect(when(new Date(2026, 11, 27, 0, 5))).toBe('when.today|00:05');
    expect(when(new Date(2026, 11, 26, 23, 55))).toBe('when.yesterday|23:55');
  });

  it('gives any other day its date', () => {
    expect(when(new Date(2026, 11, 25, 14, 5))).toBe('when.day|25 декабря|14:05');
  });
});
