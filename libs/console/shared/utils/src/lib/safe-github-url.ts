import { pageOnOrigin, type UncheckedUrl } from './page-on-origin';

const GITHUB_ORIGIN = 'https://github.com';

/**
 * `url` as a link the console may open when it is a page on github.com, else `null`. The server already allows only
 * those (`githubUrlOrNull`); the client does not take that on trust, and reads the URL with the parser rather than by
 * its prefix (#1423 S9b).
 */
export function safeGitHubUrl(url: string | UncheckedUrl | null): string | null {
  return pageOnOrigin(url, GITHUB_ORIGIN);
}
