/** The text behind each `UncheckedUrl`: kept off the object, so nothing but `pageOnOrigin` can read it. */
const UNCHECKED_TEXT = new WeakMap<object, string>();

/**
 * A URL as a server sent it, held so that nothing renders it unchecked (#1519): it is an object, not a string, so
 * binding it to `[href]` (which templates never type-check) links no page, and code that wants a string gets a type
 * error. `pageOnOrigin` is the one reader of its text.
 */
export interface UncheckedUrl {
  readonly kind: 'unchecked-url';
}

/** Holds `raw` for a later `pageOnOrigin` check. */
export function uncheckedUrl(raw: string): UncheckedUrl {
  const url: UncheckedUrl = Object.freeze({ kind: 'unchecked-url' });
  UNCHECKED_TEXT.set(url, raw);
  return url;
}

/**
 * `raw` as a link the console may open when it is a page on exactly `origin`, else `null` (#1423 S9b). Read by the URL
 * parser rather than by a prefix: the origin pins the scheme, host and port, so a look-alike host, another port or a
 * scheme change never passes, and neither do credentials (`https://user@host/…`, whose origin is still the host's).
 * The answer is the parsed, normalised href. `raw` may be an `UncheckedUrl`, checked the same way.
 */
export function pageOnOrigin(raw: unknown, origin: string): string | null {
  const text = typeof raw === 'object' && raw !== null ? UNCHECKED_TEXT.get(raw) : raw;
  if (typeof text !== 'string') {
    return null;
  }
  try {
    const url = new URL(text);
    return url.origin === origin && url.username === '' && url.password === '' ? url.href : null;
  } catch {
    // Not an absolute URL (`URL.canParse` is Safari 17+, and iOS 16.4 is supported): nothing to open.
    return null;
  }
}
