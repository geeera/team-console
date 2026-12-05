import { newUlid, ulidTimeOf } from './ulid';

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

describe('newUlid', () => {
  it('is 26 Crockford base32 characters', () => {
    expect(newUlid()).toMatch(ULID);
  });

  it('encodes the time in its first ten characters, sortable by text', () => {
    const earlier = newUlid(1_700_000_000_000);
    const later = newUlid(1_700_000_000_001);
    expect(earlier.slice(0, 10)).toBe('01HF7YAT00');
    expect(earlier.slice(0, 10) < later.slice(0, 10)).toBe(true);
  });

  it('never repeats its random tail', () => {
    const tails = new Set(Array.from({ length: 200 }, () => newUlid(0).slice(10)));
    expect(tails.size).toBe(200);
  });
});

describe('ulidTimeOf', () => {
  it('reads back the milliseconds newUlid encoded', () => {
    expect(ulidTimeOf(newUlid(1_700_000_000_123))).toBe(1_700_000_000_123);
    expect(ulidTimeOf(newUlid(0))).toBe(0);
  });

  it('answers null for text that is not a ULID or overflows 48 bits', () => {
    expect(ulidTimeOf('not-a-ulid')).toBeNull();
    expect(ulidTimeOf('01hf7yat000000000000000000')).toBeNull();
    expect(ulidTimeOf('8ZZZZZZZZZ0000000000000000')).toBeNull();
  });
});
