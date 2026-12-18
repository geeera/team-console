import { pageOnOrigin } from './page-on-origin';

const GITHUB = 'https://github.com';

describe('pageOnOrigin (#1423 S9b)', () => {
  it('keeps a page on exactly the origin, normalised', () => {
    expect(pageOnOrigin('https://github.com/acme/a/issues/1', GITHUB)).toBe(
      'https://github.com/acme/a/issues/1',
    );
    expect(pageOnOrigin('https://GitHub.com/acme/a', GITHUB)).toBe('https://github.com/acme/a');
    expect(pageOnOrigin('https://github.com:443/acme', GITHUB)).toBe('https://github.com/acme');
    expect(pageOnOrigin('https://github.com/@evil.example/x', GITHUB)).toBe(
      'https://github.com/@evil.example/x',
    );
  });

  it.each([
    'https://github.com.evil.example/x',
    'https://user:pass@github.com/acme',
    'https://user@github.com/acme',
    'https://github.com:8443/acme',
    'http://github.com/acme',
    'https://gist.github.com/acme',
    'javascript:alert(1)',
    'github.com/acme',
    '/acme/a',
    '',
  ])('refuses %s', (raw) => {
    expect(pageOnOrigin(raw, GITHUB)).toBeNull();
  });

  it('refuses what is not a string', () => {
    expect(pageOnOrigin(null, GITHUB)).toBeNull();
    expect(pageOnOrigin(42, GITHUB)).toBeNull();
  });
});
