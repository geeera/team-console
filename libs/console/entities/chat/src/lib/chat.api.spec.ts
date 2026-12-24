import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PROBLEM_TYPE_PREFIX, type ChatActionDto } from '@shared/contracts';
import {
  ChatApi,
  chatActionsUrl,
  chatActionUrl,
  chatStatusUrl,
  chatWakeUrl,
  projectChatUrl,
} from './chat.api';
import {
  CHAT_FIXTURE_IDS,
  chatActionFixture,
  chatStatusFixture,
  ownerMessageFixture,
  pmMessageFixture,
} from './chat.fixture';

describe('ChatApi', () => {
  let api: ChatApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    api = TestBed.inject(ChatApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('reads the newest page, an older one before a cursor and the tail after one', async () => {
    const first = api.page('team-console');
    const request = http.expectOne((r) => r.url === projectChatUrl('team-console'));
    // No query at all: the Worker's own page size applies, and the read stays a bodiless GET.
    expect(request.request.params.keys()).toEqual([]);
    request.flush({
      messages: [pmMessageFixture(), ownerMessageFixture()],
      nextCursor: CHAT_FIXTURE_IDS.first,
    });
    const page = await first;
    expect(page.ok && page.value.messages.map((m) => m.id)).toEqual([
      CHAT_FIXTURE_IDS.second,
      CHAT_FIXTURE_IDS.first,
    ]);

    const older = api.page('team-console', { before: CHAT_FIXTURE_IDS.first });
    http
      .expectOne((r) => r.params.get('before') === CHAT_FIXTURE_IDS.first)
      .flush({ messages: [], nextCursor: null });
    expect((await older).ok).toBe(true);

    const tail = api.page('team-console', { after: CHAT_FIXTURE_IDS.second }, 10);
    const tailRequest = http.expectOne((r) => r.params.get('after') === CHAT_FIXTURE_IDS.second);
    expect(tailRequest.request.params.get('limit')).toBe('10');
    tailRequest.flush({ messages: [], nextCursor: null });
    expect((await tail).ok).toBe(true);
  });

  it('reads a page whose card a newer Worker extended, instead of failing the whole thread (#1590)', async () => {
    const read = api.page('team-console');
    const newer = {
      ...chatActionFixture(),
      text: { title: 'Export', footnote: 'more' },
      kind: 'decision.approve',
    };
    http
      .expectOne((r) => r.url === projectChatUrl('team-console'))
      .flush({
        messages: [ownerMessageFixture(), pmMessageFixture({ action: newer as ChatActionDto })],
        nextCursor: null,
      });
    const result = await read;
    expect(result.ok && result.value.messages[1]?.action?.kind).toBe('decision.approve');
  });

  it('encodes the slug so it cannot add a path segment', async () => {
    const read = api.status('a/b');
    http.expectOne('/api/v1/projects/a%2Fb/chat/status').flush(chatStatusFixture());
    expect((await read).ok).toBe(true);
  });

  it('refuses a page or a status of the wrong shape as a failed call', async () => {
    const page = api.page('team-console');
    http
      .expectOne((r) => r.url === projectChatUrl('team-console'))
      .flush({ messages: [{ id: 'x' }], nextCursor: null });
    expect(await page).toMatchObject({ ok: false, failure: { kind: 'error' } });

    const status = api.status('team-console');
    http.expectOne(chatStatusUrl('team-console')).flush({ wake: 'sleeping' });
    expect(await status).toMatchObject({ ok: false, failure: { kind: 'error' } });
  });

  it('sends the body with its client key and answers the stored message with the turn after it', async () => {
    const sent = api.send('team-console', 'What is new?', '01M6YSNJ00000000000000K001');
    const request = http.expectOne(projectChatUrl('team-console'));
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ body: 'What is new?', clientKey: '01M6YSNJ00000000000000K001' });
    request.flush(
      { message: ownerMessageFixture(), status: chatStatusFixture({ wake: 'queued', pending: 1 }) },
      { status: 201, statusText: 'Created' },
    );
    const result = await sent;
    expect(result.ok && result.value.status.wake).toBe('queued');
  });

  it('maps a refused send to its failure, with the field of a 422', async () => {
    const sent = api.send('team-console', '   ', '01M6YSNJ00000000000000K001');
    http
      .expectOne(projectChatUrl('team-console'))
      .flush(
        { type: 'chat-invalid', title: 'Invalid request', status: 422, field: 'body' },
        { status: 422, statusText: 'Unprocessable' },
      );
    expect(await sent).toMatchObject({ ok: false, failure: { kind: 'invalid', field: 'body' } });
  });

  it('wakes the PM with an empty JSON body and reads the status back', async () => {
    const woken = api.wake('team-console');
    const request = http.expectOne(chatWakeUrl('team-console'));
    expect(request.request.body).toEqual({});
    request.flush(chatStatusFixture({ wake: 'queued', pending: 1 }));
    const result = await woken;
    expect(result.ok && result.value.wake).toBe('queued');
  });

  it('sends confirms only when a card is named, and answers the action the send ran', async () => {
    const sent = api.send('team-console', 'да', '01M6YSNJ00000000000000K001', CHAT_FIXTURE_IDS.action);
    const request = http.expectOne(projectChatUrl('team-console'));
    expect(request.request.body).toEqual({
      body: 'да',
      clientKey: '01M6YSNJ00000000000000K001',
      confirms: CHAT_FIXTURE_IDS.action,
    });
    request.flush({
      message: ownerMessageFixture({ body: 'да' }),
      status: chatStatusFixture(),
      action: chatActionFixture({ state: 'executed', link: { itemKey: 'TC-14' } }),
    });
    const result = await sent;
    expect(result.ok && result.value.action?.state).toBe('executed');
  });

  it('reads the changed cards from an inclusive instant, a full page at a time', async () => {
    const read = api.actions('team-console', '2026-11-30T10:42:00.000Z');
    const request = http.expectOne((r) => r.url === chatActionsUrl('team-console'));
    expect(request.request.params.get('changedSince')).toBe('2026-11-30T10:42:00.000Z');
    expect(request.request.params.get('limit')).toBe('100');
    request.flush({ actions: [chatActionFixture()], latestChangeAt: '2026-11-30T10:42:00.000Z' });
    const result = await read;
    expect(result.ok && result.value.actions).toHaveLength(1);

    const all = api.actions('team-console', null);
    const first = http.expectOne((r) => r.url === chatActionsUrl('team-console'));
    expect(first.request.params.has('changedSince')).toBe(false);
    first.flush({ actions: [{ id: 'not a card' }], latestChangeAt: null });
    expect(await all).toMatchObject({ ok: false, failure: { kind: 'error' } });
  });

  it('taps confirm and dismiss with an empty JSON body on the encoded card path', async () => {
    const confirmed = api.confirm('team-console', CHAT_FIXTURE_IDS.action);
    const request = http.expectOne(chatActionUrl('team-console', CHAT_FIXTURE_IDS.action, 'confirm'));
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({});
    request.flush(chatActionFixture({ state: 'executed', link: { itemKey: 'TC-14' } }));
    expect((await confirmed).ok).toBe(true);
    expect(chatActionUrl('a/b', 'x/y', 'dismiss')).toBe('/api/v1/projects/a%2Fb/chat/actions/x%2Fy/dismiss');

    const dismissed = api.dismiss('team-console', CHAT_FIXTURE_IDS.action);
    http.expectOne(chatActionUrl('team-console', CHAT_FIXTURE_IDS.action, 'dismiss')).flush(
      {
        type: `${PROBLEM_TYPE_PREFIX}chat-action-ended`,
        title: 'Conflict',
        status: 409,
        state: 'executed',
      },
      { status: 409, statusText: 'Conflict' },
    );
    expect(await dismissed).toMatchObject({ ok: false, failure: { kind: 'action-ended' } });
  });
});
