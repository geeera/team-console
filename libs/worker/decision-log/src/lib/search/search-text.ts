import { withoutInvisibles } from '@shared/plain-text';
import { stemRu } from './stem-ru';

/** A token is cut to this many code points: a pasted hash or URL never becomes one giant index entry. */
export const SEARCH_TOKEN_MAX = 64;
/** `decision_log.search_text`'s bound (0067's CHECK), in characters. */
export const SEARCH_TEXT_MAX = 8192;

const TOKEN = /[\p{L}\p{M}\p{N}]+/gu;
const CYRILLIC = /^[а-яё]+$/u;
// `maskSecretsInText`'s mark: search never matches inside it.
const REDACTION_MARK = /\[redacted:[a-z0-9-]*\]/gu;

function cutToken(token: string): string {
  const points = Array.from(token);
  return points.length > SEARCH_TOKEN_MAX ? points.slice(0, SEARCH_TOKEN_MAX).join('') : token;
}

/**
 * The search terms of `text`, in order and each once: NFC, invisibles and redaction marks removed, lower-case, `ё`
 * folded to `е`, split into words; a Russian word is stemmed here (`stemRu`), any other is left to FTS5's `porter
 * unicode61` tokenizer. The stored text and the query both go through this, so they agree by construction.
 */
export function searchTermsOf(text: string): string[] {
  const normalised = withoutInvisibles(text.normalize('NFC'))
    .replace(REDACTION_MARK, ' ')
    .toLowerCase()
    .replaceAll('ё', 'е');
  const terms = new Set<string>();
  for (const [token] of normalised.matchAll(TOKEN)) {
    const cut = cutToken(token);
    terms.add(CYRILLIC.test(cut) ? stemRu(cut) : cut);
  }
  return [...terms];
}

/** The indexed text of several fields: their terms, space-separated, each once, within `SEARCH_TEXT_MAX`. */
export function normaliseSearchText(parts: readonly string[]): string {
  const terms = new Set(parts.flatMap(searchTermsOf));
  let text = '';
  for (const term of terms) {
    const next = text === '' ? term : `${text} ${term}`;
    if (next.length > SEARCH_TEXT_MAX) {
      break;
    }
    text = next;
  }
  return text;
}
