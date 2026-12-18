import { pageOnOrigin, uncheckedUrl } from './page-on-origin';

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

  // The forms the #1516 security review ran by hand, pinned (#1519): what the URL parser makes of each, not a prefix.
  describe('the parser’s edge cases', () => {
    it.each([
      ['backslashes for slashes', 'https:\\\\github.com\\acme\\a', 'https://github.com/acme/a'],
      ['a backslash path', 'https://github.com\\acme\\a', 'https://github.com/acme/a'],
      ['a mixed slash and backslash', 'https:/\\github.com/acme', 'https://github.com/acme'],
      [
        'a backslash before an @ in the path',
        'https://github.com\\@evil.example/x',
        'https://github.com/@evil.example/x',
      ],
      ['a %-encoded host letter', 'https://%67ithub.com/acme', 'https://github.com/acme'],
      ['a %-encoded host dot', 'https://github%2Ecom/x', 'https://github.com/x'],
      ['an empty userinfo', 'https://@github.com/acme', 'https://github.com/acme'],
      ['the default port', 'https://github.com:443/acme', 'https://github.com/acme'],
    ])('keeps %s, normalised to the origin', (_case, raw, href) => {
      expect(pageOnOrigin(raw, GITHUB)).toBe(href);
    });

    it.each([
      ['a backslash that makes github.com the userinfo', 'https://evil.example\\@github.com/x'],
      ['a %-encoded dot into another host', 'https://github.com%2eevil.example/x'],
      ['a trailing-dot host', 'https://github.com./acme'],
      ['an xn-- look-alike host', 'https://xn--gthub-n4a.com/x'],
      ['a Cyrillic look-alike host', 'https://g\u0456thub.com/x'],
      ['a user before the host', 'https://github.com@evil.example/x'],
      ['a user name', 'https://user@github.com/x'],
      ['a password alone', 'https://:pass@github.com/x'],
      ['the http port', 'https://github.com:80/x'],
      ['another port', 'https://github.com:8443/x'],
    ])('refuses %s', (_case, raw) => {
      expect(pageOnOrigin(raw, GITHUB)).toBeNull();
    });
  });

  describe('an UncheckedUrl (#1519)', () => {
    it('is checked like the text it holds', () => {
      expect(pageOnOrigin(uncheckedUrl('https://github.com/acme/a'), GITHUB)).toBe(
        'https://github.com/acme/a',
      );
      expect(pageOnOrigin(uncheckedUrl('https://evil.example/x'), GITHUB)).toBeNull();
      expect(pageOnOrigin(uncheckedUrl('javascript:alert(1)'), GITHUB)).toBeNull();
    });

    it('shows nothing of its text to anything else', () => {
      const url = uncheckedUrl('https://github.com/acme/a');

      expect(String(url)).not.toContain('github');
      expect(JSON.stringify(url)).not.toContain('github');
      expect(Object.values(url)).toEqual(['unchecked-url']);
    });

    it('refuses any other object', () => {
      expect(pageOnOrigin({ kind: 'unchecked-url' }, GITHUB)).toBeNull();
      expect(pageOnOrigin(new URL('https://github.com/acme'), GITHUB)).toBeNull();
    });
  });
});
