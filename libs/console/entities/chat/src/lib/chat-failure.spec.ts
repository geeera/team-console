import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { PROBLEM_TYPE_PREFIX } from '@shared/contracts';
import { TimeoutError } from 'rxjs';
import {
  canRetypeChatConfirmation,
  chatFailureKeyOf,
  chatFailureOf,
  closesChatCard,
  endsChatConfirmation,
} from './chat-failure';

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
    ['a card the item outran', http(409, 'chat-action-stale'), 'action-stale', null],
    ['a card past its time', http(409, 'chat-action-expired'), 'action-expired', null],
    ['a card no longer open', http(409, 'chat-action-ended', { state: 'dismissed' }), 'action-ended', null],
    ['a console-only card', http(409, 'chat-action-console-only'), 'action-console-only', null],
    ['a write that raced the card', http(409, 'chat-action-conflict'), 'action-conflict', null],
    ['a card that is not there', http(404, 'chat-action-not-found'), 'action-not-found', null],
    ['more than the word with a card', http(422, 'chat-confirm-word'), 'confirm-word', null],
    [
      'a decision that takes another word',
      http(422, 'chat-confirm-word', { confirm: 'key' }),
      'decision-word',
      null,
    ],
    [
      'a decision the console alone takes',
      http(409, 'decision-console-only', { reason: 'sensitive' }),
      'decision-console-only',
      null,
    ],
    [
      'a reject without a reason',
      http(422, 'decision-reason-invalid', { reason: 'missing' }),
      'decision-reason',
      null,
    ],
    ['a file that is gone', http(404, 'attachment-not-found'), 'files-refused', null],
    ['a file already sent', http(409, 'attachment-not-linkable'), 'files-refused', null],
    ['files that are off', http(503, 'attachments-off'), 'files-off', null],
  ] as const)('maps %s', (_, error, kind, field) => {
    const failure = chatFailureOf(error);
    expect(failure.kind).toBe(kind);
    expect(failure.field).toBe(field);
  });

  it('keeps the Retry-After wait of a 429, which the console never retries by itself', () => {
    const failure = chatFailureOf(http(429, 'rate-limited', {}, new HttpHeaders({ 'Retry-After': '45' })));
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

  it('ends a confirming send a decision refused, and closes the card only where the console decides', () => {
    const word = chatFailureOf(http(422, 'chat-confirm-word', { confirm: 'tap' }));
    const reason = chatFailureOf(http(422, 'decision-reason-invalid'));
    const consoleOnly = chatFailureOf(http(409, 'decision-console-only'));
    expect([word, reason, consoleOnly].map(endsChatConfirmation)).toEqual([true, true, true]);
    expect([word, reason, consoleOnly].map(closesChatCard)).toEqual([false, false, true]);
  });

  it('lets the owner retype a decision’s word only where a word can confirm it', () => {
    const refusals = ['word', 'key', 'tap'].map((confirm) =>
      chatFailureOf(http(422, 'chat-confirm-word', { confirm })),
    );
    expect(refusals.map(canRetypeChatConfirmation)).toEqual([true, true, false]);
    expect(refusals.map(chatFailureKeyOf)).toEqual([
      'chat.actionErr.decisionWord',
      'chat.actionErr.decisionWord',
      'chat.actionErr.decisionTap',
    ]);
    expect(canRetypeChatConfirmation(chatFailureOf(http(422, 'chat-confirm-word')))).toBe(false);
  });

  it('words every card refusal with its own line, and closes the card for all but a raced write', () => {
    const slugs = [
      'chat-action-stale',
      'chat-action-expired',
      'chat-action-ended',
      'chat-action-console-only',
      'chat-action-not-found',
    ];
    for (const slug of slugs) {
      const failure = chatFailureOf(http(slug === 'chat-action-not-found' ? 404 : 409, slug));
      expect(chatFailureKeyOf(failure)).toMatch(/^chat\.actionErr\./);
      expect(closesChatCard(failure)).toBe(true);
    }
    expect(closesChatCard(chatFailureOf(http(409, 'chat-action-conflict')))).toBe(false);
    expect(closesChatCard(chatFailureOf(http(422, 'chat-confirm-word')))).toBe(false);
    expect(closesChatCard(chatFailureOf(http(0)))).toBe(false);
  });

  it('ends a confirmation on a closed card or a body that is no confirmation word, never on a retryable failure', () => {
    expect(endsChatConfirmation(chatFailureOf(http(409, 'chat-action-stale')))).toBe(true);
    expect(endsChatConfirmation(chatFailureOf(http(422, 'chat-confirm-word')))).toBe(true);
    expect(endsChatConfirmation(chatFailureOf(http(409, 'chat-action-conflict')))).toBe(false);
    expect(endsChatConfirmation(chatFailureOf(http(500)))).toBe(false);
    expect(endsChatConfirmation(chatFailureOf(http(0)))).toBe(false);
  });
});
