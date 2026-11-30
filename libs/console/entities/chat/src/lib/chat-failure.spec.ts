import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { PROBLEM_TYPE_PREFIX } from '@shared/contracts';
import { TimeoutError } from 'rxjs';
import { chatFailureKeyOf, chatFailureOf } from './chat-failure';

function http(status: number, slug?: string, extra: Record<string, unknown> = {}, headers?: HttpHeaders) {
  return new HttpErrorResponse({
    status,
    url: '/api/v1/projects/team-console/chat',
    ...(headers === undefined ? {} : { headers }),
    error:
      slug === undefined ? 'plain' : { type: `${PROBLEM_TYPE_PREFIX}${slug}`, title: 'x', status, ...extra },
  });
}

describe('chatFailureOf', () => {
  it.each([
    ['a blank or too long body', http(422, 'chat-invalid', { field: 'body' }), 'invalid', 'body'],
    ['a key reused for another text', http(422, 'chat-key-reused'), 'key-reused', null],
    ['nothing pending on a wake', http(409, 'chat-nothing-pending'), 'nothing-pending', null],
    ['the PM switched off', http(409, 'role-disabled', { role: 'pm' }), 'role-disabled', null],
    ['another 409', http(409, 'project-archived'), 'error', null],
    ['a member writing', http(403, 'member-role'), 'forbidden', null],
    ["another account's project", http(404, 'project-not-found'), 'not-found', null],
    ['a body past the write limit', http(413, 'payload-too-large'), 'invalid', null],
    ['no answer', http(0), 'offline', null],
    ['a 500', http(500, 'internal'), 'error', null],
  ] as const)('maps %s', (_, error, kind, field) => {
    const failure = chatFailureOf(error);
    expect(failure.kind).toBe(kind);
    expect(failure.field).toBe(field);
  });

  it('keeps the Retry-After wait of a 429, which the console never retries by itself', () => {
    const failure = chatFailureOf(
      http(429, 'rate-limited', {}, new HttpHeaders({ 'Retry-After': '45' })),
    );
    expect(failure).toMatchObject({ kind: 'rate-limited', slug: 'rate-limited', retryAfterSeconds: 45 });
  });

  it('reads a timeout, a thrown non-HTTP error and an expired session apart', () => {
    expect(chatFailureOf(new TimeoutError()).kind).toBe('timeout');
    expect(chatFailureOf(new Error('shape')).kind).toBe('error');
    expect(chatFailureOf(http(401, 'access-missing')).kind).toBe('session-expired');
  });

  it('names a reused key for every failure kind', () => {
    for (const error of [http(422, 'chat-invalid'), http(429, 'rate-limited'), http(0), http(500)]) {
      expect(chatFailureKeyOf(chatFailureOf(error))).toMatch(/^(jobs\.err|commands\.error)\./);
    }
    expect(chatFailureKeyOf(chatFailureOf(http(0)))).toBe('commands.error.offline');
  });
});
