import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ChatApi, chatStatusUrl, chatWakeUrl, projectChatUrl } from './chat.api';
import { CHAT_FIXTURE_IDS, chatStatusFixture, ownerMessageFixture, pmMessageFixture } from './chat.fixture';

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
});
