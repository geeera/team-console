/**
 * `raw` as a link the console may open when it is a page on exactly `origin`, else `null` (#1423 S9b). Read by the URL
 * parser rather than by a prefix: the origin pins the scheme, host and port, so a look-alike host, another port or a
 * scheme change never passes, and neither do credentials (`https://user@host/…`, whose origin is still the host's).
 * The answer is the parsed, normalised href.
 */
export function pageOnOrigin(raw: unknown, origin: string): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  try {
    const url = new URL(raw);
    return url.origin === origin && url.username === '' && url.password === '' ? url.href : null;
  } catch {
    // Not an absolute URL (`URL.canParse` is Safari 17+, and iOS 16.4 is supported): nothing to open.
    return null;
  }
}
