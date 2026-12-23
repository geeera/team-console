import { uncheckedUrl } from './page-on-origin';
import { safeGitHubUrl } from './safe-github-url';

describe('safeGitHubUrl', () => {
  it('passes a github.com page, checked or not yet', () => {
    expect(safeGitHubUrl('https://github.com/a/b/issues/1')).toBe('https://github.com/a/b/issues/1');
    expect(safeGitHubUrl(uncheckedUrl('https://github.com/a/b'))).toBe('https://github.com/a/b');
  });

  it('refuses another scheme, a look-alike host, credentials and no URL', () => {
    expect(safeGitHubUrl('javascript:alert(1)')).toBeNull();
    expect(safeGitHubUrl('http://github.com/a')).toBeNull();
    expect(safeGitHubUrl('https://github.com.evil.example/a')).toBeNull();
    expect(safeGitHubUrl('https://user@github.com/a')).toBeNull();
    expect(safeGitHubUrl('not a url')).toBeNull();
    expect(safeGitHubUrl(null)).toBeNull();
  });
});
