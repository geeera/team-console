import { isValidSlug } from '@shared/contracts';

/**
 * Where a tapped notification may lead (#11 builds the URL on the server): the cross-project Needs you list, the
 * account owner's notices (#793), one question in its project, the same question with the confirmation of the
 * recommended answer open (#1323, the «Как рекомендовано» button), or the project's PM chat (#17). Anything else is
 * ignored — a notification never navigates the app anywhere else.
 */
export type PushTarget =
  | { readonly kind: 'needs-you' }
  | { readonly kind: 'notices' }
  | { readonly kind: 'question'; readonly slug: string; readonly number: number }
  | { readonly kind: 'question-recommended'; readonly slug: string; readonly number: number }
  | { readonly kind: 'chat'; readonly slug: string };

/**
 * The path segment after `questions` of the push button's URL (`/p/{slug}/questions/recommended#n`, #1323): the
 * questions screen opens the confirmation of the recommended answer for `#n`. Opening it writes nothing.
 */
export const RECOMMENDED_SEGMENT = 'recommended';

const QUESTIONS_PATH = /^\/p\/([^/]+)\/questions(?:\/(recommended))?$/;
const CHAT_PATH = /^\/p\/([^/]+)\/chat$/;
// Any origin works as the base; the check is that the URL stays on it, i.e. is a same-origin path.
const BASE = 'https://console.invalid';

/** The `#n` of `/p/{slug}/questions#n`: digits only, a positive safe integer; anything else is no target. */
export function questionNumberOf(fragment: string | null | undefined): number | null {
  if (typeof fragment !== 'string' || !/^\d{1,15}$/.test(fragment)) {
    return null;
  }
  const number = Number(fragment);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export function pushTargetOf(url: unknown): PushTarget | null {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//') || url.includes('\\')) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(url, BASE);
  } catch {
    return null;
  }
  // Canonical form only: a URL the parser had to rewrite (dot segments, escapes) is not one the Worker built.
  if (parsed.origin !== BASE || parsed.search !== '' || `${parsed.pathname}${parsed.hash}` !== url) {
    return null;
  }
  if (parsed.pathname === '/needs-you') {
    return parsed.hash === '' ? { kind: 'needs-you' } : null;
  }
  if (parsed.pathname === '/notices') {
    return parsed.hash === '' ? { kind: 'notices' } : null;
  }
  const chat = CHAT_PATH.exec(parsed.pathname)?.[1];
  if (chat !== undefined) {
    return parsed.hash === '' && isValidSlug(chat) ? { kind: 'chat', slug: chat } : null;
  }
  const match = QUESTIONS_PATH.exec(parsed.pathname);
  const slug = match?.[1];
  const number = questionNumberOf(parsed.hash.slice(1));
  if (slug === undefined || !isValidSlug(slug) || number === null || !parsed.hash.startsWith('#')) {
    return null;
  }
  return match?.[2] === RECOMMENDED_SEGMENT
    ? { kind: 'question-recommended', slug, number }
    : { kind: 'question', slug, number };
}
