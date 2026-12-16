import { httpFailureOf, kindBySlug, type HttpFailureTable } from '@console/shared/api';
import {
  hasSearchHit,
  itemLabelOf,
  searchTermsOf,
  UnexpectedDecisionLogResponse,
} from '@console/entities/decision-log';
import { projectAccountRoleOf } from '@console/entities/runner';
import type { AccountMembershipDto, DecisionLogEntryDto, DecisionLogRef } from '@shared/contracts';

/** The later decisions of the same project that may replace one, the same task's first (UX §7.2 step 3). */
export interface SupersedeCandidates {
  readonly sameItem: readonly DecisionLogEntryDto[];
  readonly others: readonly DecisionLogEntryDto[];
}

/**
 * Entries that may replace `decision`: the same project, decided strictly later (the server's rule too), never the
 * entry itself. Order is kept (the API's newest first).
 */
export function supersedeCandidatesOf(
  decision: DecisionLogEntryDto,
  entries: readonly DecisionLogEntryDto[],
): SupersedeCandidates {
  const decidedAt = Date.parse(decision.decidedAt);
  const later = entries.filter(
    (entry) =>
      entry.id !== decision.id &&
      entry.project.slug === decision.project.slug &&
      Date.parse(entry.decidedAt) > decidedAt,
  );
  return {
    sameItem: later.filter((entry) => entry.item.number === decision.item.number),
    others: later.filter((entry) => entry.item.number !== decision.item.number),
  };
}

/** The candidates whose title, task or words hold every searched word (the sheet's own field, read locally). */
export function matchingCandidates(candidates: SupersedeCandidates, q: string): SupersedeCandidates {
  const terms = searchTermsOf(q);
  if (terms.length === 0) {
    return candidates;
  }
  const matches = (entry: DecisionLogEntryDto): boolean => {
    const haystack = [entry.item.title, itemLabelOf(entry), entry.ownerSaid, entry.text].join(' ');
    return terms.every(
      (term) => hasSearchHit(haystack, [term]) || haystack.toLocaleLowerCase().includes(term),
    );
  };
  return { sameItem: candidates.sameItem.filter(matches), others: candidates.others.filter(matches) };
}

export function candidateCount(candidates: SupersedeCandidates): number {
  return candidates.sameItem.length + candidates.others.length;
}

/**
 * Why a mark was not stored:
 * - `exists` — 409: the entry is already replaced (`replacement` names by what, when the server said);
 * - `not-later` — 422 `decision-link-invalid`: the pick is no longer a later decision of the project (a race);
 * - `not-found` — 404: one of the two entries is gone or hidden;
 * - `forbidden` — 403: this session may not mark (not the account's owner);
 * - `offline`, `session-expired`, `error` — the write may not have landed; «Повторить» sends the same request.
 */
export type SupersedeFailureKind =
  'exists' | 'not-later' | 'not-found' | 'forbidden' | 'offline' | 'session-expired' | 'error';

export interface SupersedeFailure {
  readonly kind: SupersedeFailureKind;
  readonly replacement: Pick<DecisionLogRef, 'id' | 'decidedAt'> | null;
}

const FAILURES: HttpFailureTable<SupersedeFailureKind> = {
  sessionExpired: 'session-expired',
  offline: 'offline',
  byStatus: {
    403: 'forbidden',
    404: 'not-found',
    409: kindBySlug({ 'decision-link-exists': 'exists' }, 'error'),
    422: kindBySlug({ 'decision-link-invalid': 'not-later' }, 'error'),
  },
  otherwise: 'error',
};

/** Code points of the replacing decision's words in the link. */
const REPLACEMENT_WORDS_MAX = 80;

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** Branches on the status and the problem slug; a non-HTTP error is rethrown. */
export function supersedeFailureOf(error: unknown): SupersedeFailure {
  if (error instanceof UnexpectedDecisionLogResponse) {
    return { kind: 'error', replacement: null };
  }
  const { kind, problem } = httpFailureOf(error, FAILURES);
  const id = problem?.extensions['supersededBy'];
  const decidedAt = problem?.extensions['supersededByDecidedAt'];
  const replacement =
    kind === 'exists' &&
    typeof id === 'number' &&
    Number.isSafeInteger(id) &&
    id > 0 &&
    typeof decidedAt === 'string' &&
    INSTANT.test(decidedAt)
      ? { id, decidedAt }
      : null;
  return { kind, replacement };
}

/** Whether «Повторить» may send the same request again: the outcome is unknown, not refused. */
export function isRetryable(failure: SupersedeFailure): boolean {
  return failure.kind === 'offline' || failure.kind === 'error';
}

/**
 * Whether the «Отметить как заменённое» action shows on an entry (#1441): only once the memberships have loaded and
 * name the caller an owner of the entry's own account. An entry whose project the caller's list does not place
 * (`accountId` unknown) and a caller who is a member there never see it; the API's 403 stays the backstop.
 */
export function canMarkSuperseded(
  accountId: string | undefined,
  memberships: readonly AccountMembershipDto[],
): boolean {
  return accountId !== undefined && projectAccountRoleOf(memberships, accountId) === 'owner';
}

/** `text` cut to `max` code points with «…», never inside a surrogate pair. */
export function truncateWords(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
}

/** The replacing entry's words as the «Заменено решением …» link shows them: one line, cut with «…»; `null`: none. */
export function replacementWordsOf(ref: Pick<DecisionLogRef, 'ownerSaid'>): string | null {
  const words = ref.ownerSaid.trim().replace(/\s+/g, ' ');
  return words === '' ? null : truncateWords(words, REPLACEMENT_WORDS_MAX);
}
