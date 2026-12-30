import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { IDLE_POLL_MS } from '@console/shared/utils';
import type { AccountNoticeDto, AccountNoticeListDto, AccountNoticesReadAllDto } from '@shared/contracts';
import { NoticesApi, UnexpectedNoticeResponse } from './notices.api';
import { NoticesStore } from './notices.store';

const notice = (id: string, readAt: string | null = null): AccountNoticeDto => ({
  id,
  accountId: '01M6YSNJ000000000000000001',
  kind: 'runner.scope_serving',
  payload: { projectSlug: 'storify', trigger: 'created', runnerCount: 2 },
  createdAt: '2026-11-20T10:00:00.000Z',
  readAt,
});

const problem = (status: number, slug: string): HttpErrorResponse =>
  new HttpErrorResponse({
    status,
    error: { type: `https://team-console/problems/${slug}`, title: 'x', status },
  });

/** A deferred answer, so a case can see the store while a call is in flight. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Failure = Error | HttpErrorResponse;

// `HttpErrorResponse` implements `Error` without extending it, so `instanceof Error` alone would resolve it.
const isFailure = (value: unknown): value is Failure =>
  value instanceof Error || value instanceof HttpErrorResponse;

/** A NoticesApi whose answers each case queues; every call is recorded. */
class FakeNoticesApi {
  readonly lists: (AccountNoticeListDto | Failure | Promise<AccountNoticeListDto>)[] = [];
  readonly reads: (undefined | Failure)[] = [];
  readonly readAlls: (AccountNoticesReadAllDto | Failure)[] = [];
  listCalls = 0;
  readonly readCalls: string[] = [];
  readAllCalls = 0;

  list(): Promise<AccountNoticeListDto> {
    this.listCalls += 1;
    const next = this.lists.shift() ?? { notices: [], unreadCount: 0 };
    return isFailure(next) ? Promise.reject(next) : Promise.resolve(next);
  }

  markRead(id: string): Promise<void> {
    this.readCalls.push(id);
    const next = this.reads.shift();
    return isFailure(next) ? Promise.reject(next) : Promise.resolve();
  }

  markAllRead(): Promise<AccountNoticesReadAllDto> {
    this.readAllCalls += 1;
    const next = this.readAlls.shift() ?? { marked: 0 };
    return isFailure(next) ? Promise.reject(next) : Promise.resolve(next);
  }
}

describe('NoticesStore', () => {
  let api: FakeNoticesApi;

  function setup(): NoticesStore {
    api = new FakeNoticesApi();
    TestBed.configureTestingModule({ providers: [{ provide: NoticesApi, useValue: api }] });
    return TestBed.inject(NoticesStore);
  }

  it('reads the inbox once for concurrent callers and exposes the list, the count and the badge', async () => {
    const store = setup();
    const pending = deferred<AccountNoticeListDto>();
    api.lists.push(pending.promise);
    expect(store.badgeCount()).toBeNull();

    const first = store.ready();
    const second = store.refresh();
    expect(store.status()).toBe('loading');
    pending.resolve({ notices: [notice('a'), notice('b', '2026-11-21T00:00:00.000Z')], unreadCount: 1 });
    await Promise.all([first, second]);

    expect(api.listCalls).toBe(1);
    expect(store.status()).toBe('ready');
    expect(store.notices().map((row) => row.id)).toEqual(['a', 'b']);
    expect(store.unreadCount()).toBe(1);
    expect(store.hasUnread()).toBe(true);
    expect(store.badgeCount()).toBe(1);
    // `ready` after the first read is a no-op, `refresh` reads again.
    await store.ready();
    expect(api.listCalls).toBe(1);
    await store.refresh();
    expect(api.listCalls).toBe(2);
  });

  it('is forbidden for an identity that owns no account, and in error for any other first failure', async () => {
    const forbidden = setup();
    api.lists.push(problem(403, 'account-owner-only'));
    await forbidden.refresh();
    expect(forbidden.status()).toBe('forbidden');
    expect(forbidden.failure()).toEqual({ kind: 'forbidden', slug: 'account-owner-only' });
    expect(forbidden.badgeCount()).toBeNull();

    TestBed.resetTestingModule();
    const broken = setup();
    api.lists.push(new UnexpectedNoticeResponse('/api/v1/notices'));
    await broken.refresh();
    expect(broken.status()).toBe('error');
    expect(broken.failure()).toEqual({ kind: 'error', slug: null });
  });

  it('keeps the last list on a failed refresh and hides the badge until a read succeeds again', async () => {
    const store = setup();
    api.lists.push({ notices: [notice('a')], unreadCount: 1 });
    await store.refresh();
    api.lists.push(new HttpErrorResponse({ status: 0 }));

    await store.refresh();

    expect(store.status()).toBe('ready');
    expect(store.notices().map((row) => row.id)).toEqual(['a']);
    expect(store.failure()).toEqual({ kind: 'offline', slug: null });
    expect(store.badgeCount()).toBeNull();
    expect(store.refreshing()).toBe(false);

    api.lists.push({ notices: [notice('a')], unreadCount: 1 });
    await store.refresh();
    expect(store.failure()).toBeNull();
    expect(store.badgeCount()).toBe(1);
  });

  it('marks one notice read: the row and the count follow, and a second mark asks the Worker nothing', async () => {
    const store = setup();
    api.lists.push({ notices: [notice('a'), notice('b')], unreadCount: 2 });
    await store.refresh();

    await expect(store.markRead('a')).resolves.toBe(true);
    expect(api.readCalls).toEqual(['a']);
    expect(store.notices()[0]?.readAt).toEqual(expect.any(String));
    expect(store.notices()[1]?.readAt).toBeNull();
    expect(store.unreadCount()).toBe(1);

    await expect(store.markRead('a')).resolves.toBe(true);
    expect(api.readCalls).toEqual(['a']);
    await expect(store.markRead('zz')).resolves.toBe(false);
    expect(api.readCalls).toEqual(['a']);
  });

  it('drops a notice the Worker no longer counts as this user’s (404) and reads the inbox again', async () => {
    const store = setup();
    api.lists.push({ notices: [notice('a'), notice('b')], unreadCount: 2 });
    await store.refresh();
    api.reads.push(problem(404, 'notice-not-found'));
    api.lists.push({ notices: [notice('b')], unreadCount: 1 });

    await expect(store.markRead('a')).resolves.toBe(false);
    // The store's own re-read, not one of the case's.
    await vi.waitFor(() => expect(api.listCalls).toBe(2));
    await vi.waitFor(() => expect(store.refreshing()).toBe(false));

    expect(store.actionFailure()).toEqual({ kind: 'not-found', slug: 'notice-not-found' });
    expect(store.notices().map((row) => row.id)).toEqual(['b']);
    expect(store.unreadCount()).toBe(1);
    expect(api.listCalls).toBe(2);
  });

  it('a list read before a mark never puts the notice back to unread: the inbox is read again', async () => {
    const store = setup();
    api.lists.push({ notices: [notice('a'), notice('b')], unreadCount: 2 });
    await store.ready();
    const old = deferred<AccountNoticeListDto>();
    api.lists.push(old.promise, {
      notices: [notice('a', '2026-11-20T11:00:00.000Z'), notice('b')],
      unreadCount: 1,
    });

    const refreshed = store.refresh();
    expect(await store.markRead('a')).toBe(true);
    old.resolve({ notices: [notice('a'), notice('b')], unreadCount: 2 });
    await refreshed;

    expect(store.notices().map((row) => row.readAt !== null)).toEqual([true, false]);
    expect(store.unreadCount()).toBe(1);
    expect(api.listCalls).toBe(3);
  });

  it('a list that answers while the mark is on its way counts the notice once', async () => {
    const store = setup();
    api.lists.push({ notices: [notice('a'), notice('b')], unreadCount: 2 });
    await store.ready();
    const sent = deferred<void>();
    vi.spyOn(api, 'markRead').mockReturnValueOnce(sent.promise);
    const after = { notices: [notice('a', '2026-11-20T11:00:00.000Z'), notice('b')], unreadCount: 1 };
    api.lists.push(after, after);

    const marked = store.markRead('a');
    const refreshed = store.refresh();
    await Promise.resolve();
    sent.resolve();
    await Promise.all([marked, refreshed]);

    expect(store.unreadCount()).toBe(1);
  });

  it('keeps the row unread when the mark fails for another reason, and reports why', async () => {
    const store = setup();
    api.lists.push({ notices: [notice('a')], unreadCount: 1 });
    await store.refresh();
    api.reads.push(new HttpErrorResponse({ status: 0 }));

    await expect(store.markRead('a')).resolves.toBe(false);

    expect(store.notices()[0]?.readAt).toBeNull();
    expect(store.unreadCount()).toBe(1);
    expect(store.actionFailure()).toEqual({ kind: 'offline', slug: null });
    expect(store.isMarking()).toBe(false);
  });

  it('marks everything read on the Worker’s answer, and nothing locally when it fails', async () => {
    const store = setup();
    api.lists.push({
      notices: [notice('a'), notice('b'), notice('c', '2026-11-21T00:00:00.000Z')],
      unreadCount: 2,
    });
    await store.refresh();
    api.readAlls.push(problem(500, 'internal'));

    await expect(store.markAllRead()).resolves.toBe(false);
    expect(store.unreadCount()).toBe(2);
    expect(store.actionFailure()).toEqual({ kind: 'error', slug: 'internal' });

    api.readAlls.push({ marked: 2 });
    await expect(store.markAllRead()).resolves.toBe(true);
    expect(store.unreadCount()).toBe(0);
    expect(store.hasUnread()).toBe(false);
    expect(store.notices().every((row) => row.readAt !== null)).toBe(true);
    expect(store.actionFailure()).toBeNull();
    // Nothing unread: the Worker is not asked again.
    await expect(store.markAllRead()).resolves.toBe(true);
    expect(api.readAllCalls).toBe(2);
  });
  describe('start (#793 slice 5)', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('reads now, every minute while visible, and on return to the front; stop ends it', async () => {
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      const store = setup();
      const stop = store.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.listCalls).toBe(1);

      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
      expect(api.listCalls).toBe(2);

      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS * 3);
      expect(api.listCalls).toBe(2);

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(api.listCalls).toBe(3);

      stop();
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS * 2);
      expect(api.listCalls).toBe(3);
      visibility.mockRestore();
    });

    it('stops asking once the Worker says this identity owns no account', async () => {
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      const store = setup();
      api.lists.push(problem(403, 'account-owner-only'));
      const stop = store.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.status()).toBe('forbidden');

      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS * 3);
      expect(api.listCalls).toBe(1);
      stop();
      visibility.mockRestore();
    });
  });
});
