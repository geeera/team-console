import { DECISION_LOG_QUERY_MAX, DECISION_LOG_TERMS_MAX } from '@shared/contracts';
import { searchTermsOf } from './search-text';

/**
 * A search query as FTS5 `MATCH` takes it: `none` when nothing is left to search for after normalisation (no MATCH
 * clause at all), `match` with every term as a quoted FTS string (`"` doubled) joined by spaces, which FTS5 reads as
 * AND. No operator survives: `OR`, `NOT`, `NEAR`, `*` and `(` are words or nothing. Bound as one parameter.
 */
export type FtsQuery =
  | { readonly kind: 'none' }
  | { readonly kind: 'match'; readonly query: string; readonly terms: readonly string[] }
  | { readonly kind: 'too-long' }
  | { readonly kind: 'too-many-terms' };

function quoted(term: string): string {
  return `"${term.replaceAll('"', '""')}"`;
}

export function ftsQueryOf(q: string): FtsQuery {
  if (Array.from(q).length > DECISION_LOG_QUERY_MAX) {
    return { kind: 'too-long' };
  }
  const terms = searchTermsOf(q);
  if (terms.length === 0) {
    return { kind: 'none' };
  }
  if (terms.length > DECISION_LOG_TERMS_MAX) {
    return { kind: 'too-many-terms' };
  }
  return { kind: 'match', query: terms.map(quoted).join(' '), terms };
}
