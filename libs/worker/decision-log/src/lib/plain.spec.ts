import { describe, expect, it } from 'vitest';
import { storedTextOf } from './plain';

// A shape the redactor knows, built at run time so the source holds no token-looking literal.
const TOKEN = `ghp_${'A1b2C3d4E5'.repeat(4).slice(0, 36)}`;

describe('storedTextOf', () => {
  it('masks a token and says so', () => {
    const stored = storedTextOf(`use ${TOKEN} now`, 2000);
    expect(stored.text).not.toContain(TOKEN);
    expect(stored.text).toMatch(/^use \[redacted:[a-z-]+\] now$/);
    expect(stored.masked).toBe(true);
  });

  it('masks a token split by invisibles', () => {
    const split = `${TOKEN.slice(0, 10)}\u200b${TOKEN.slice(10)}`;
    expect(storedTextOf(split, 2000).text).toMatch(/^\[redacted:[a-z-]+\]$/);
  });

  it('flattens markdown when asked, and keeps the words verbatim otherwise', () => {
    expect(storedTextOf('**bold** and [link](https://example.com)', 2000, true).text).toBe('bold and link');
    expect(storedTextOf('«*важно*»', 2000).text).toBe('«*важно*»');
  });

  it('removes invisibles', () => {
    expect(storedTextOf('a‮b', 100).text).toBe('ab');
  });

  it('cuts at the bound in code points and marks it', () => {
    expect(storedTextOf('😀'.repeat(5), 3)).toEqual({ text: '😀😀😀', truncated: true, masked: false });
    expect(storedTextOf('abc', 3)).toEqual({ text: 'abc', truncated: false, masked: false });
  });
});
