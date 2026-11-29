import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { AccountNoticeDto } from '@shared/contracts';
import {
  NOTICES_READ_ALL_URL,
  NOTICES_URL,
  NoticesApi,
  noticeReadUrl,
  UnexpectedNoticeResponse,
} from './notices.api';

const ID = '01M6YSNJ0000000000000N4001';
const notice: AccountNoticeDto = {
  id: ID,
  accountId: '01M6YSNJ000000000000000001',
  kind: 'runner.scope_serving',
  payload: { projectSlug: 'storify', trigger: 'created', runnerCount: 2 },
  createdAt: '2026-11-20T10:00:00.000Z',
  readAt: null,
};

describe('NoticesApi', () => {
  let api: NoticesApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    api = TestBed.inject(NoticesApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('reads the inbox and refuses a body of the wrong shape', async () => {
    const good = api.list();
    http.expectOne(NOTICES_URL).flush({ notices: [notice], unreadCount: 1 });
    await expect(good).resolves.toEqual({ notices: [notice], unreadCount: 1 });

    const worse = api.list();
    http
      .expectOne(NOTICES_URL)
      .flush({ notices: [{ ...notice, payload: { runnerNames: ['x'] } }], unreadCount: 1 });
    await expect(worse).rejects.toBeInstanceOf(UnexpectedNoticeResponse);
  });

  it('marks one notice read by its id, encoded, with an empty JSON body', async () => {
    const marking = api.markRead(ID);
    const post = http.expectOne(noticeReadUrl(ID));
    expect(post.request.method).toBe('POST');
    expect(post.request.url).toBe(`${NOTICES_URL}/${ID}/read`);
    expect(post.request.body).toEqual({});
    post.flush('', { status: 204, statusText: 'No Content' });
    await expect(marking).resolves.toBeUndefined();

    expect(noticeReadUrl('a/b')).toBe('/api/v1/notices/a%2Fb/read');
  });

  it('marks everything read and reads the count back', async () => {
    const marking = api.markAllRead();
    const post = http.expectOne(NOTICES_READ_ALL_URL);
    expect(post.request.method).toBe('POST');
    post.flush({ marked: 3 });
    await expect(marking).resolves.toEqual({ marked: 3 });

    const worse = api.markAllRead();
    http.expectOne(NOTICES_READ_ALL_URL).flush({ marked: -1 });
    await expect(worse).rejects.toBeInstanceOf(UnexpectedNoticeResponse);
  });
});
