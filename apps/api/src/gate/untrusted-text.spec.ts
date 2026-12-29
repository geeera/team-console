import { lineOf } from './untrusted-text';

describe('lineOf', () => {
  it('masks a named token whose value stands on the next line', () => {
    const line = lineOf('lint TC_JOB_TOKEN\n=\u2028abcdefgh12');

    expect(line).toMatch(/^lint /);
    expect(line).not.toContain('abcdefgh12');
  });

  it('is one line of at most 500 code points', () => {
    expect(lineOf('lint\r\nand test')).toBe('lint and test');
    expect(Array.from(lineOf('a'.repeat(600)))).toHaveLength(500);
  });
});
