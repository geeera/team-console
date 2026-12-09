import { DEFAULT_RETRY_AFTER_SECONDS, retryAtOf } from './retry-at';

const NOW = Date.parse('2026-12-09T10:00:00.000Z');

describe('retryAtOf', () => {
  it('dates the retry by the answer’s Retry-After', () => {
    expect(retryAtOf({ retryAfterSeconds: 30 }, NOW)).toBe('2026-12-09T10:00:30.000Z');
  });

  it('falls back to the default wait when the answer names none', () => {
    expect(DEFAULT_RETRY_AFTER_SECONDS).toBe(60);
    expect(retryAtOf({ retryAfterSeconds: null }, NOW)).toBe('2026-12-09T10:01:00.000Z');
  });

  it('falls back to the default wait when there is no answer at all', () => {
    expect(retryAtOf(null, NOW)).toBe('2026-12-09T10:01:00.000Z');
  });
});
