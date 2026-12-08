import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { PROBLEM_TYPE_PREFIX } from '@shared/contracts';
import { TimeoutError } from 'rxjs';
import { httpFailureCauseOf, httpFailureOf, kindBySlug, type HttpFailureTable } from './http-failure';

type Kind =
  | 'timeout'
  | 'unexpected'
  | 'session-expired'
  | 'offline'
  | 'forbidden'
  | 'not-found'
  | 'exists'
  | 'invalid'
  | 'rate-limited'
  | 'by-slug'
  | 'error';

const TABLE: HttpFailureTable<Kind> = {
  timeout: 'timeout',
  unexpected: 'unexpected',
  sessionExpired: 'session-expired',
  offline: 'offline',
  bySlug: { 'any-status-slug': 'by-slug' },
  byStatus: {
    403: 'forbidden',
    404: 'not-found',
    409: kindBySlug({ 'job-exists': 'exists' }, 'error'),
    422: 'invalid',
    429: 'rate-limited',
  },
  otherwise: 'error',
};

function answer(status: number, slug?: string, extra: Record<string, unknown> = {}): HttpErrorResponse {
  return new HttpErrorResponse({
    status,
    headers: new HttpHeaders({ 'Content-Type': 'application/problem+json' }),
    error:
      slug === undefined ? null : { type: `${PROBLEM_TYPE_PREFIX}${slug}`, title: 'x', status, ...extra },
  });
}

const offline = (): HttpErrorResponse =>
  new HttpErrorResponse({ status: 0, error: new ProgressEvent('error') });

describe('httpFailureCauseOf', () => {
  it('a TimeoutError is a timeout', () => {
    expect(httpFailureCauseOf(new TimeoutError())).toEqual({ cause: 'timeout' });
  });

  it('anything that is not an HTTP answer is unexpected', () => {
    expect(httpFailureCauseOf(new Error('bug'))).toEqual({ cause: 'unexpected' });
  });

  it("Access's opaque redirect is an expired session, not offline (#367)", () => {
    const redirect = new HttpErrorResponse({ status: 0, url: 'https://team.cloudflareaccess.com/login' });

    expect(httpFailureCauseOf(redirect)).toEqual({ cause: 'session-expired' });
  });

  it('status 0 with no answer is offline and keeps the problem', () => {
    expect(httpFailureCauseOf(offline())).toEqual({
      cause: 'offline',
      problem: expect.objectContaining({ status: 0, slug: null }),
    });
  });

  it('any other status is an answer with its problem', () => {
    expect(httpFailureCauseOf(answer(409, 'job-exists'))).toEqual({
      cause: 'answered',
      problem: expect.objectContaining({ status: 409, slug: 'job-exists' }),
    });
  });
});

describe('httpFailureOf', () => {
  const kindOf = (error: unknown): Kind => httpFailureOf(error, TABLE).kind;

  it.each([
    [403, 'forbidden'],
    [404, 'not-found'],
    [422, 'invalid'],
    [429, 'rate-limited'],
    [500, 'error'],
    [502, 'error'],
  ] as const)('maps status %i to %s', (status, kind) => {
    expect(kindOf(answer(status))).toBe(kind);
  });

  it('a status rule that is a function reads the slug', () => {
    expect(kindOf(answer(409, 'job-exists'))).toBe('exists');
    expect(kindOf(answer(409, 'something-else'))).toBe('error');
    expect(kindOf(answer(409))).toBe('error');
  });

  it('a listed slug wins over its status', () => {
    expect(kindOf(answer(404, 'any-status-slug'))).toBe('by-slug');
    expect(kindOf(answer(500, 'any-status-slug'))).toBe('by-slug');
  });

  it('a slug that names an Object member is never looked up on the prototype', () => {
    expect(kindOf(answer(500, 'constructor'))).toBe('error');
    expect(kindOf(answer(403, 'to-string'))).toBe('forbidden');
  });

  it('a network failure is offline and keeps the problem for its Retry-After', () => {
    const match = httpFailureOf(offline(), TABLE);

    expect(match.kind).toBe('offline');
    expect(match.problem).toEqual(expect.objectContaining({ status: 0 }));
  });

  it('a 401 Access login page is an expired session with no problem', () => {
    const login = new HttpErrorResponse({
      status: 401,
      headers: new HttpHeaders({ 'Content-Type': 'text/html' }),
      error: '<html></html>',
    });

    expect(httpFailureOf(login, TABLE)).toEqual({ kind: 'session-expired', problem: null });
  });

  it('a timeout and an unexpected error carry no problem', () => {
    expect(httpFailureOf(new TimeoutError(), TABLE)).toEqual({ kind: 'timeout', problem: null });
    expect(httpFailureOf(new Error('bug'), TABLE)).toEqual({ kind: 'unexpected', problem: null });
  });

  it('the answer keeps its slug, extensions and Retry-After for the caller', () => {
    const error = new HttpErrorResponse({
      status: 429,
      headers: new HttpHeaders({ 'Retry-After': '30' }),
      error: { type: `${PROBLEM_TYPE_PREFIX}chat-rate`, title: 'x', status: 429, field: 'body' },
    });

    expect(httpFailureOf(error, TABLE)).toEqual({
      kind: 'rate-limited',
      problem: expect.objectContaining({
        slug: 'chat-rate',
        extensions: { field: 'body' },
        retryAfterSeconds: 30,
      }),
    });
  });

  it('without a timeout kind a timeout counts as unexpected', () => {
    const { timeout: _omitted, ...table } = TABLE;

    expect(httpFailureOf(new TimeoutError(), table).kind).toBe('unexpected');
  });

  it('without an unexpected kind a non-HTTP error is rethrown, a timeout included', () => {
    const { timeout: _t, unexpected: _u, ...table } = TABLE;
    const bug = new Error('bug');

    expect(() => httpFailureOf(bug, table)).toThrow(bug);
    expect(() => httpFailureOf(new TimeoutError(), table)).toThrow(TimeoutError);
    expect(httpFailureOf(answer(404), table).kind).toBe('not-found');
  });

  it('without status or slug tables every answer is otherwise', () => {
    const table: HttpFailureTable<Kind> = {
      sessionExpired: 'session-expired',
      offline: 'offline',
      otherwise: 'error',
    };

    expect(httpFailureOf(answer(403), table).kind).toBe('error');
    expect(httpFailureOf(offline(), table).kind).toBe('offline');
  });
});

describe('kindBySlug', () => {
  const rule = kindBySlug<Kind>({ 'job-exists': 'exists' }, 'error');
  const problemOf = (slug: string | null) => ({
    status: 409,
    slug,
    problem: null,
    extensions: {},
    retryAfterSeconds: null,
  });

  it('answers the listed kind for a listed slug', () => {
    expect(rule(problemOf('job-exists'))).toBe('exists');
  });

  it('answers otherwise for another slug, no slug, or a prototype member name', () => {
    expect(rule(problemOf('job-gone'))).toBe('error');
    expect(rule(problemOf(null))).toBe('error');
    expect(rule(problemOf('constructor'))).toBe('error');
  });
});
