import { HttpErrorResponse } from '@angular/common/http';
import { TimeoutError } from 'rxjs';
import { isAccessSessionExpired } from './access-session';
import { httpProblemOf, type HttpProblem } from './http-problem';

/**
 * How a failed console API call ended, before any screen words it. The order is fixed here once: a timeout, then
 * anything that is not an HTTP answer, then Access's expired session — before the status-0 check, because Access's
 * redirect arrives as an opaque status 0 while the network works (#367) — then no answer at all, then an answer.
 */
export type HttpFailureCause =
  | { readonly cause: 'timeout' }
  | { readonly cause: 'unexpected' }
  | { readonly cause: 'session-expired' }
  | { readonly cause: 'offline'; readonly problem: HttpProblem }
  | { readonly cause: 'answered'; readonly problem: HttpProblem };

/** Classifies anything an `HttpClient` call (with an optional rxjs `timeout`) threw; never throws. */
export function httpFailureCauseOf(error: unknown): HttpFailureCause {
  if (error instanceof TimeoutError) {
    return { cause: 'timeout' };
  }
  if (!(error instanceof HttpErrorResponse)) {
    return { cause: 'unexpected' };
  }
  if (isAccessSessionExpired(error, error.error)) {
    return { cause: 'session-expired' };
  }
  const problem = httpProblemOf(error);
  return problem.status === 0 ? { cause: 'offline', problem } : { cause: 'answered', problem };
}

/** A kind, or a function of the answer's problem for a kind that depends on its slug or extensions. */
export type HttpFailureRule<K extends string> = K | ((problem: HttpProblem) => K);

/**
 * One entity's failure table. Branches on the status and the problem slug only, never on `title` or `detail`.
 * An answer is looked up by slug first (a slug means the same under any status), then by status, then `otherwise`.
 */
export interface HttpFailureTable<K extends string> {
  /** An rxjs `TimeoutError`; omitted, it counts as `unexpected`. */
  readonly timeout?: K;
  /** Anything thrown that is not an HTTP answer; omitted, it is a programming error and is rethrown. */
  readonly unexpected?: K;
  /**
   * Cloudflare Access wants a new login. Pick the entity's generic failure, never `offline`: the app root replaces
   * the screen with «Сессия истекла» anyway (#1254), so this kind only has to be harmless underneath.
   */
  readonly sessionExpired: K;
  /** Status 0: no answer arrived (offline, aborted, blocked). Such an answer carries no body to read a slug from. */
  readonly offline: K;
  readonly bySlug?: Readonly<Partial<Record<string, HttpFailureRule<K>>>>;
  readonly byStatus?: Readonly<Partial<Record<number, HttpFailureRule<K>>>>;
  readonly otherwise: K;
}

export interface HttpFailureMatch<K extends string> {
  readonly kind: K;
  /** The answer behind the kind; null for a timeout, an unexpected error or an expired session. */
  readonly problem: HttpProblem | null;
}

/** Maps a failed call to its entity's kind through `table`; the entity then builds its own failure from the match. */
export function httpFailureOf<K extends string>(
  error: unknown,
  table: HttpFailureTable<K>,
): HttpFailureMatch<K> {
  const failure = httpFailureCauseOf(error);
  switch (failure.cause) {
    case 'timeout':
      return unanswered(table.timeout ?? table.unexpected, error);
    case 'unexpected':
      return unanswered(table.unexpected, error);
    case 'session-expired':
      return { kind: table.sessionExpired, problem: null };
    case 'offline':
      return { kind: table.offline, problem: failure.problem };
    case 'answered':
      return { kind: answeredKindOf(failure.problem, table), problem: failure.problem };
  }
}

/** A status rule for slug-specific kinds under one status: a listed slug's kind, any other slug (or none) `otherwise`. */
export function kindBySlug<K extends string>(
  kinds: Readonly<Partial<Record<string, K>>>,
  otherwise: K,
): (problem: HttpProblem) => K {
  return ({ slug }) => listedKindOf(kinds, slug) ?? otherwise;
}

// `Object.hasOwn`: a slug such as `constructor` must never reach a prototype member.
function listedKindOf<V>(
  table: Readonly<Partial<Record<string | number, V>>> | undefined,
  key: string | number | null,
): V | undefined {
  return key !== null && table !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;
}

function unanswered<K extends string>(kind: K | undefined, error: unknown): HttpFailureMatch<K> {
  if (kind === undefined) {
    throw error;
  }
  return { kind, problem: null };
}

function answeredKindOf<K extends string>(problem: HttpProblem, table: HttpFailureTable<K>): K {
  const rule = listedKindOf(table.bySlug, problem.slug) ?? listedKindOf(table.byStatus, problem.status);
  if (rule === undefined) {
    return table.otherwise;
  }
  return typeof rule === 'function' ? rule(problem) : rule;
}
