import { effect } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { UNDO_DURATION_MS } from '@console/shared/ui';
import type {
  ChatActionDto,
  ChatActionListDto,
  ChatMessageDto,
  ChatPageDto,
  ChatSendDto,
  ChatStatusDto,
} from '@shared/contracts';
import type { ChatFailure, ChatResult } from './chat-failure';
import { ChatApi, type ChatCursor } from './chat.api';
import {
  CHAT_FIXTURE_IDS,
  chatActionFixture,
  chatDecisionFixture,
  chatStatusFixture,
  ownerMessageFixture,
  pmMessageFixture,
} from './chat.fixture';
import { CHAT_HOLD_EXPIRY_MARGIN_MS, CHAT_IDLE_POLL_MS, CHAT_LIVE_POLL_MS, ChatStore } from './chat.store';

const ok = <T>(value: T): ChatResult<T> => ({ ok: true, value });
const failed = (kind: ChatFailure['kind'], retryAfterSeconds: number | null = null): ChatResult<never> => ({
  ok: false,
  failure: { kind, slug: null, field: null, retryAfterSeconds },
});
const pageOf = (messages: ChatMessageDto[], nextCursor: string | null = null): ChatResult<ChatPageDto> =>
  ok({ messages, nextCursor });

const KEY = '01M6YSNJ00000000000000K001';
const THIRD = ownerMessageFixture({ id: CHAT_FIXTURE_IDS.third, body: 'And the demo?' });
const FOURTH = pmMessageFixture({ id: CHAT_FIXTURE_IDS.fourth, body: 'Friday, as planned.' });

/** A ChatApi whose answers each case queues; every call is recorded. */
class FakeChatApi {
  readonly pages: ChatResult<ChatPageDto>[] = [];
  readonly statuses: ChatResult<ChatStatusDto>[] = [];
  readonly sends: ChatResult<ChatSendDto>[] = [];
  readonly wakes: ChatResult<ChatStatusDto>[] = [];
  readonly actionReads: ChatResult<ChatActionListDto>[] = [];
  readonly taps: ChatResult<ChatActionDto>[] = [];
  readonly pageCalls: (ChatCursor | null)[] = [];
  readonly sendCalls: { body: string; clientKey: string; confirms?: string }[] = [];
  readonly actionCalls: (string | null)[] = [];
  readonly tapCalls: string[] = [];
  wakeCalls = 0;
  statusCalls = 0;
  /** Set to hold a send open until the case releases it. */
  sendGate: Promise<void> | null = null;

  page(slug: string, cursor: ChatCursor | null = null): Promise<ChatResult<ChatPageDto>> {
    this.pageCalls.push(cursor);
    return Promise.resolve(this.pages.shift() ?? pageOf([]));
  }

  status(): Promise<ChatResult<ChatStatusDto>> {
    this.statusCalls += 1;
    return Promise.resolve(this.statuses.shift() ?? ok(chatStatusFixture()));
  }

  async send(
    slug: string,
    body: string,
    clientKey: string,
    confirms?: string,
  ): Promise<ChatResult<ChatSendDto>> {
    this.sendCalls.push({ body, clientKey, ...(confirms === undefined ? {} : { confirms }) });
    await this.sendGate;
    return this.sends.shift() ?? ok({ message: ownerMessageFixture({ body }), status: chatStatusFixture() });
  }

  actions(slug: string, changedSince: string | null): Promise<ChatResult<ChatActionListDto>> {
    this.actionCalls.push(changedSince);
    return Promise.resolve(this.actionReads.shift() ?? ok({ actions: [], latestChangeAt: null }));
  }

  confirm(
    slug: string,
    id: string,
    { keepalive = false }: { keepalive?: boolean } = {},
  ): Promise<ChatResult<ChatActionDto>> {
    this.tapCalls.push(`confirm:${id}${keepalive ? ':keepalive' : ''}`);
    return Promise.resolve(this.taps.shift() ?? failed('error'));
  }

  dismiss(slug: string, id: string): Promise<ChatResult<ChatActionDto>> {
    this.tapCalls.push(`dismiss:${id}`);
    return Promise.resolve(this.taps.shift() ?? failed('error'));
  }

  wake(): Promise<ChatResult<ChatStatusDto>> {
    this.wakeCalls += 1;
    return Promise.resolve(this.wakes.shift() ?? ok(chatStatusFixture({ wake: 'queued', pending: 1 })));
  }
}

describe('ChatStore', () => {
  let api: FakeChatApi;
  let visibility: ReturnType<typeof vi.spyOn>;

  function setup(): ChatStore {
    api = new FakeChatApi();
    TestBed.configureTestingModule({ providers: [ChatStore, { provide: ChatApi, useValue: api }] });
    return TestBed.inject(ChatStore);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });

  afterEach(() => {
    visibility.mockRestore();
    vi.useRealTimers();
  });

  it('starts once when an effect starts it, as the thread does', () => {
    const store = setup();
    const watch = vi.spyOn(store, 'watch');
    const runner = TestBed.runInInjectionContext(() =>
      effect((onCleanup) => {
        // A loop is a failed test here, not a hung one.
        if (watch.mock.calls.length < 3) {
          onCleanup(store.watch('team-console'));
        }
      }),
    );
    TestBed.tick();
    expect(watch).toHaveBeenCalledOnce();
    runner.destroy();
  });

  it('reads the newest page and shows it ascending by id, with the status beside it', async () => {
    const store = setup();
    api.pages.push(pageOf([pmMessageFixture(), ownerMessageFixture()], CHAT_FIXTURE_IDS.first));
    api.statuses.push(ok(chatStatusFixture({ latestMessageId: CHAT_FIXTURE_IDS.second })));
    const stop = store.watch('team-console');
    expect(store.status()).toBe('loading');
    await vi.advanceTimersByTimeAsync(0);

    expect(store.status()).toBe('ready');
    expect(store.messages().map((m) => m.id)).toEqual([CHAT_FIXTURE_IDS.first, CHAT_FIXTURE_IDS.second]);
    expect(store.hasOlder()).toBe(true);
    expect(store.wake()?.wake).toBe('idle');
    // The page already held the newest message: no tail read.
    expect(api.pageCalls).toEqual([null]);
    stop();
  });

  it('reads the tail only when the status says the newest message moved, and never re-reads one it holds', async () => {
    const store = setup();
    api.pages.push(pageOf([pmMessageFixture(), ownerMessageFixture()]));
    api.statuses.push(ok(chatStatusFixture({ latestMessageId: CHAT_FIXTURE_IDS.second })));
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.pageCalls).toHaveLength(1);

    // The same newest id a minute later: nothing to read.
    api.statuses.push(ok(chatStatusFixture({ latestMessageId: CHAT_FIXTURE_IDS.second })));
    await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
    expect(api.pageCalls).toHaveLength(1);

    // A newer id: the tail after the newest held, appended once even if it repeats a held row.
    api.statuses.push(ok(chatStatusFixture({ latestMessageId: CHAT_FIXTURE_IDS.fourth })));
    api.pages.push(pageOf([pmMessageFixture(), THIRD, FOURTH]));
    await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
    expect(api.pageCalls).toEqual([null, { after: CHAT_FIXTURE_IDS.second }]);
    expect(store.messages().map((m) => m.id)).toEqual([
      CHAT_FIXTURE_IDS.first,
      CHAT_FIXTURE_IDS.second,
      CHAT_FIXTURE_IDS.third,
      CHAT_FIXTURE_IDS.fourth,
    ]);
    stop();
  });

  it('loads older pages before the cursor in front of the thread, without duplicates, until the start', async () => {
    const store = setup();
    api.pages.push(pageOf([FOURTH, THIRD], CHAT_FIXTURE_IDS.third));
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.hasOlder()).toBe(true);

    api.pages.push(pageOf([pmMessageFixture(), ownerMessageFixture(), THIRD], null));
    const older = store.older();
    expect(store.olderStatus()).toBe('loading');
    // A second tap while the page is on its way reads nothing more.
    await store.older();
    await older;
    expect(api.pageCalls).toEqual([null, { before: CHAT_FIXTURE_IDS.third }]);
    expect(store.messages().map((m) => m.id)).toEqual([
      CHAT_FIXTURE_IDS.first,
      CHAT_FIXTURE_IDS.second,
      CHAT_FIXTURE_IDS.third,
      CHAT_FIXTURE_IDS.fourth,
    ]);
    expect(store.hasOlder()).toBe(false);
    expect(store.olderStatus()).toBe('idle');

    // At the start, another call is a no-op.
    await store.older();
    expect(api.pageCalls).toHaveLength(2);
    stop();
  });

  it('keeps the thread and reports an older page that failed, so Retry can ask again', async () => {
    const store = setup();
    api.pages.push(pageOf([THIRD], CHAT_FIXTURE_IDS.third));
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    api.pages.push(failed('offline'));
    await store.older();
    expect(store.olderStatus()).toBe('error');
    expect(store.messages()).toHaveLength(1);
    expect(store.hasOlder()).toBe(true);
    stop();
  });

  it('polls the status every 10 s while the turn is live and every minute otherwise, only while visible', async () => {
    const store = setup();
    api.statuses.push(ok(chatStatusFixture({ wake: 'queued', pending: 1 })));
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.statusCalls).toBe(1);
    expect(store.isLive()).toBe(true);

    api.statuses.push(ok(chatStatusFixture({ wake: 'running', pending: 1 })));
    await vi.advanceTimersByTimeAsync(CHAT_LIVE_POLL_MS);
    expect(api.statusCalls).toBe(2);

    api.statuses.push(ok(chatStatusFixture()));
    await vi.advanceTimersByTimeAsync(CHAT_LIVE_POLL_MS);
    expect(api.statusCalls).toBe(3);
    expect(store.isLive()).toBe(false);
    await vi.advanceTimersByTimeAsync(CHAT_LIVE_POLL_MS);
    expect(api.statusCalls).toBe(3);
    await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS - CHAT_LIVE_POLL_MS);
    expect(api.statusCalls).toBe(4);

    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS * 3);
    expect(api.statusCalls).toBe(4);
    stop();
  });

  it('reads the status at the live pace at once after a new start, not a minute later (#1612)', async () => {
    const store = setup();
    const refused = chatStatusFixture({ wake: 'failed', failure: 'repository-changed', pending: 1 });
    api.statuses.push(ok(refused));
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);

    api.wakes.push(ok(chatStatusFixture({ wake: 'queued', pending: 1 })));
    await store.wakePm();
    expect(store.isLive()).toBe(true);
    api.statuses.push(ok(refused));
    await vi.advanceTimersByTimeAsync(CHAT_LIVE_POLL_MS);
    expect(store.wake()?.failure).toBe('repository-changed');
    stop();
  });

  it('reads the status at the live pace at once after a message was sent (#1612)', async () => {
    const store = setup();
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    api.sends.push(
      ok({ message: ownerMessageFixture(), status: chatStatusFixture({ wake: 'queued', pending: 1 }) }),
    );
    await store.send('What is new?', KEY);
    const before = api.statusCalls;
    await vi.advanceTimersByTimeAsync(CHAT_LIVE_POLL_MS);
    expect(api.statusCalls).toBe(before + 1);
    stop();
  });

  it('asks for one wake per stale status, never in a loop, and again only for a new thread state', async () => {
    const store = setup();
    const stale = chatStatusFixture({ wake: 'stale', pending: 1, latestMessageId: CHAT_FIXTURE_IDS.third });
    api.pages.push(pageOf([THIRD]));
    api.statuses.push(ok(stale));
    // The wake is refused (the role is off): the same stale status must not be woken again.
    api.wakes.push(failed('role-disabled'));
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.wakeCalls).toBe(1);
    expect(store.wakeFailure()?.kind).toBe('role-disabled');

    api.statuses.push(ok(stale), ok(stale));
    await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS * 2);
    expect(api.statusCalls).toBe(3);
    expect(api.wakeCalls).toBe(1);

    // A newer message makes it a new stale status: one more wake, which this time queues the job.
    api.statuses.push(ok({ ...stale, latestMessageId: CHAT_FIXTURE_IDS.fourth }));
    api.pages.push(pageOf([FOURTH]));
    await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
    expect(api.wakeCalls).toBe(2);
    expect(store.wake()?.wake).toBe('queued');
    expect(store.wakeFailure()).toBeNull();
    stop();
  });

  it('says whether a failure came from a status read or from the wake itself (#1644)', async () => {
    const store = setup();
    api.pages.push(pageOf([THIRD]));
    api.statuses.push(
      ok(chatStatusFixture({ wake: 'running', pending: 1, latestMessageId: CHAT_FIXTURE_IDS.third })),
    );
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.wakeFailureFrom()).toBeNull();

    api.statuses.push(failed('offline'));
    await store.refreshStatus();
    expect(store.wakeFailure()?.kind).toBe('offline');
    expect(store.wakeFailureFrom()).toBe('status');

    api.wakes.push(failed('rate-limited', 60));
    await store.wakePm();
    expect(store.wakeFailureFrom()).toBe('wake');

    api.statuses.push(
      ok(chatStatusFixture({ wake: 'running', pending: 1, latestMessageId: CHAT_FIXTURE_IDS.third })),
    );
    await store.refreshStatus();
    expect(store.wakeFailure()).toBeNull();
    expect(store.wakeFailureFrom()).toBeNull();
    stop();
  });

  it('shows a send as sending, then as the stored row, and clears the pending entry', async () => {
    const store = setup();
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    let release = (): void => undefined;
    api.sendGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sent = store.send('What is new?', KEY);
    expect(store.pending()).toMatchObject([{ clientKey: KEY, body: 'What is new?', state: 'sending' }]);
    expect(store.isSending()).toBe(true);
    api.sends.push(
      ok({
        message: ownerMessageFixture({ body: 'What is new?' }),
        status: chatStatusFixture({ wake: 'queued' }),
      }),
    );
    release();
    const result = await sent;
    expect(result.ok).toBe(true);
    expect(store.pending()).toEqual([]);
    expect(store.messages().map((m) => m.body)).toEqual(['What is new?']);
    expect(store.wake()?.wake).toBe('queued');
    stop();
  });

  it('holds why an owner’s command word ran nothing, by message, until the thread is left (#1553 slice 3)', async () => {
    const store = setup();
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    const message = ownerMessageFixture({ body: 'стоп' });
    api.sends.push(
      ok({
        message,
        status: chatStatusFixture(),
        commandRefused: { kind: 'run.stop', reason: 'run-idle' },
      }),
    );
    await store.send('стоп', KEY);
    expect(store.commandRefusalOf(message.id)).toEqual({ kind: 'run.stop', reason: 'run-idle' });
    expect(store.commandRefusalOf(CHAT_FIXTURE_IDS.third)).toBeNull();
    stop();
    store.watch('other-project')();
    expect(store.commandRefusalOf(message.id)).toBeNull();
  });

  it('keeps two failed sends in the order they were written', async () => {
    const store = setup();
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    api.sends.push(failed('timeout'), failed('timeout'));
    await store.send('first', 'key-first-01');
    await vi.advanceTimersByTimeAsync(1000);
    await store.send('second', 'key-second-02');
    expect(store.pending().map((send) => send.body)).toEqual(['first', 'second']);
    expect(store.pending().every((send) => send.startedAt !== '')).toBe(true);
    stop();
  });

  it('keeps a failed send as not sent and resends it under the same client key on retry', async () => {
    const store = setup();
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    api.sends.push(failed('timeout'));
    await store.send('What is new?', KEY);
    expect(store.pending()).toMatchObject([
      { clientKey: KEY, state: 'failed', failure: { kind: 'timeout' } },
    ]);
    expect(store.messages()).toEqual([]);

    await store.retry(KEY);
    expect(api.sendCalls).toEqual([
      { body: 'What is new?', clientKey: KEY },
      { body: 'What is new?', clientKey: KEY },
    ]);
    expect(store.pending()).toEqual([]);
    expect(store.messages()).toHaveLength(1);
    // A key no longer pending is nothing to retry.
    await store.retry(KEY);
    expect(api.sendCalls).toHaveLength(2);
    stop();
  });

  it('remembers a 403 on send: a member reads the chat and never writes it', async () => {
    const store = setup();
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.writeRefused()).toBe(false);
    api.sends.push(failed('forbidden'));
    await store.send('Hello', KEY);
    expect(store.writeRefused()).toBe(true);
    stop();
    store.watch('storify')();
    expect(store.writeRefused()).toBe(false);
  });

  it('does not retry a 429 by itself: the failure and its wait stay for the owner', async () => {
    const store = setup();
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    api.sends.push(failed('rate-limited', 30));
    await store.send('Again', KEY);
    await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS * 2);
    expect(api.sendCalls).toHaveLength(1);
    expect(store.pending()[0]?.failure).toMatchObject({ kind: 'rate-limited', retryAfterSeconds: 30 });
    stop();
  });

  it('reports a first page that failed and reads it again with the next status; a forbidden read says so', async () => {
    const store = setup();
    // The first page, and the retry the first status read makes at once.
    api.pages.push(failed('offline'), failed('offline'));
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.status()).toBe('error');
    expect(api.pageCalls).toEqual([null, null]);

    api.pages.push(pageOf([THIRD]));
    await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
    expect(store.status()).toBe('ready');
    expect(store.messages()).toHaveLength(1);
    stop();

    api.pages.push(failed('forbidden'));
    const next = store.watch('storify');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.status()).toBe('forbidden');
    next();
  });

  it('drops a read that answers after the view moved to another project', async () => {
    const store = setup();
    let release = (): void => undefined;
    api.sendGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stop = store.watch('team-console');
    await vi.advanceTimersByTimeAsync(0);
    const sent = store.send('For team-console', KEY);
    stop();
    const next = store.watch('storify');
    await vi.advanceTimersByTimeAsync(0);
    release();
    await sent;
    expect(store.slug()).toBe('storify');
    expect(store.messages()).toEqual([]);
    expect(store.pending()).toEqual([]);
    next();
  });

  describe('action cards (#1553)', () => {
    const CARD = chatActionFixture();
    const REPLY = pmMessageFixture({ action: CARD });
    const refusedBy = (kind: ChatFailure['kind']): ChatResult<never> => failed(kind);

    beforeEach(() => {
      vi.setSystemTime(new Date('2026-11-30T10:45:00.000Z'));
    });

    async function watching(
      status: Partial<ChatStatusDto> = {},
    ): Promise<{ store: ChatStore; stop: () => void }> {
      const store = setup();
      api.pages.push(pageOf([REPLY, ownerMessageFixture()]));
      api.statuses.push(ok(chatStatusFixture({ actionsChangedAt: CARD.changedAt, ...status })));
      const stop = store.watch('team-console');
      await vi.advanceTimersByTimeAsync(0);
      return { store, stop };
    }

    it('reads once from the oldest card held on open, then only when the status names a newer change', async () => {
      const { store, stop } = await watching();
      expect(api.actionCalls).toEqual([CARD.createdAt]);
      api.statuses.push(ok(chatStatusFixture({ actionsChangedAt: CARD.changedAt })));
      await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
      expect(api.actionCalls).toHaveLength(1);
      expect(store.newestOpenProposal()?.id).toBe(CARD.id);
      stop();
    });

    it('reads the changed cards from the newest one held, pages on while full, and puts them on their messages', async () => {
      const { store, stop } = await watching();
      const page = Array.from({ length: 100 }, (_, index) =>
        chatActionFixture({
          id: `01M6YSNJ00000000000000B${String(index).padStart(3, '0')}`,
          messageId: `01M6YSNJ00000000000000M${String(index).padStart(3, '0')}`,
          changedAt: '2026-11-30T10:43:00.000Z',
        }),
      );
      const executed = chatActionFixture({ state: 'executed', changedAt: '2026-11-30T10:44:00.000Z' });
      api.actionReads.push(
        ok({ actions: page, latestChangeAt: executed.changedAt }),
        ok({ actions: [executed], latestChangeAt: executed.changedAt }),
      );
      api.statuses.push(ok(chatStatusFixture({ actionsChangedAt: executed.changedAt })));
      await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
      expect(api.actionCalls).toEqual([CARD.createdAt, CARD.changedAt, '2026-11-30T10:43:00.000Z']);
      expect(store.messages()[1]?.action?.state).toBe('executed');
      expect(store.newestOpenProposal()).toBeNull();

      // The same change again reads nothing more.
      api.statuses.push(ok(chatStatusFixture({ actionsChangedAt: executed.changedAt })));
      await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
      expect(api.actionCalls).toHaveLength(3);
      stop();
    });

    it('reads a change to an older card even when a newer card already came on its message', async () => {
      const { store, stop } = await watching();
      const replaced = chatActionFixture({ state: 'stale', changedAt: '2026-11-30T10:44:00.000Z' });
      const newer = chatActionFixture({
        id: CHAT_FIXTURE_IDS.otherAction,
        messageId: CHAT_FIXTURE_IDS.fourth,
        createdAt: replaced.changedAt,
        changedAt: replaced.changedAt,
      });
      api.statuses.push(
        ok(
          chatStatusFixture({
            latestMessageId: CHAT_FIXTURE_IDS.fourth,
            actionsChangedAt: replaced.changedAt,
          }),
        ),
      );
      api.pages.push(pageOf([pmMessageFixture({ id: CHAT_FIXTURE_IDS.fourth, action: newer })]));
      api.actionReads.push(ok({ actions: [replaced, newer], latestChangeAt: replaced.changedAt }));
      await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
      expect(api.actionCalls).toEqual([CARD.createdAt, CARD.createdAt]);
      expect(store.messages()[1]?.action?.state).toBe('stale');
      expect(store.newestOpenProposal()?.id).toBe(CHAT_FIXTURE_IDS.otherAction);
      stop();
    });

    it('moves the cursor on without a read when no card is held', async () => {
      const store = setup();
      api.pages.push(pageOf([pmMessageFixture(), ownerMessageFixture()]));
      api.statuses.push(ok(chatStatusFixture({ actionsChangedAt: '2026-11-30T10:44:00.000Z' })));
      const stop = store.watch('team-console');
      await vi.advanceTimersByTimeAsync(0);
      expect(api.actionCalls).toEqual([]);
      stop();
    });

    it('shows an open proposal expired at its expiresAt, without a read', async () => {
      const { store, stop } = await watching();
      expect(store.stateOf(CARD)).toBe('proposed');
      await vi.advanceTimersByTimeAsync(27 * 60_000);
      TestBed.tick();
      expect(store.stateOf(CARD)).toBe('expired');
      expect(store.newestOpenProposal()).toBeNull();
      stop();
    });

    it('runs a tap once at a time, and puts the Worker’s answer on the card', async () => {
      const { store, stop } = await watching();
      api.taps.push(
        ok(
          chatActionFixture({
            state: 'executed',
            link: { itemKey: 'TC-14' },
            changedAt: '2026-11-30T10:45:00.000Z',
          }),
        ),
      );
      const tapped = store.tap(CARD.id, 'confirm');
      expect(store.tapOf(CARD.id)).toBe('confirm');
      expect((await store.tap(CARD.id, 'dismiss')).ok).toBe(false);
      await tapped;
      expect(api.tapCalls).toEqual([`confirm:${CARD.id}`]);
      expect(store.tapOf(CARD.id)).toBeNull();
      expect(store.messages()[1]?.action?.link?.itemKey).toBe('TC-14');
      stop();
    });

    describe('a decision held before it is sent (#1553 slice 4)', () => {
      const DECISION = chatDecisionFixture();
      const DONE = chatDecisionFixture({
        state: 'executed',
        decision: null,
        changedAt: '2026-11-30T10:45:00.000Z',
      });

      async function decision() {
        const store = setup();
        api.pages.push(pageOf([pmMessageFixture({ action: DECISION })]));
        api.statuses.push(ok(chatStatusFixture()));
        const stop = store.watch('team-console');
        await vi.advanceTimersByTimeAsync(0);
        api.taps.push(ok(DONE));
        return { store, stop };
      }

      it('waits out the undo time, then sends once', async () => {
        const { store, stop } = await decision();
        store.answer(DECISION, 'confirm');
        store.answer(DECISION, 'confirm');
        await vi.advanceTimersByTimeAsync(UNDO_DURATION_MS - 1);
        expect(store.isHeld(DECISION.id)).toBe(true);
        expect(api.tapCalls).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(store.isHeld(DECISION.id)).toBe(false);
        expect(api.tapCalls).toEqual([`confirm:${DECISION.id}`]);
        stop();
        expect(api.tapCalls).toHaveLength(1);
      });

      it('sends nothing once taken back', async () => {
        const { store, stop } = await decision();
        store.answer(DECISION, 'confirm');
        store.undoHeld(DECISION.id);
        expect(store.isHeld(DECISION.id)).toBe(false);
        await vi.advanceTimersByTimeAsync(UNDO_DURATION_MS * 2);
        stop();
        expect(api.tapCalls).toEqual([]);
      });

      it.each([
        ['the page is closed', () => window.dispatchEvent(new Event('pagehide'))],
        [
          'the page is hidden',
          () => {
            visibility.mockReturnValue('hidden');
            document.dispatchEvent(new Event('visibilitychange'));
          },
        ],
        ['the thread is left', (stop: () => void) => stop()],
      ])('sends at once, able to outlive the page, when %s', async (_, leave) => {
        const { store, stop } = await decision();
        store.answer(DECISION, 'confirm');
        leave(stop);
        expect(api.tapCalls).toEqual([`confirm:${DECISION.id}:keepalive`]);
        stop();
        await vi.advanceTimersByTimeAsync(UNDO_DURATION_MS);
        expect(api.tapCalls).toHaveLength(1);
      });

      it('leaves before the card expires', async () => {
        const { store, stop } = await decision();
        const expiresAt = new Date(Date.now() + CHAT_HOLD_EXPIRY_MARGIN_MS + 2_000).toISOString();
        store.answer({ ...DECISION, expiresAt }, 'confirm');
        await vi.advanceTimersByTimeAsync(2_000);
        expect(api.tapCalls).toHaveLength(1);
        stop();
      });

      it.each([
        ['closed', { state: 'stale' as const }],
        ['stopped saying what it decides', { decision: null }],
      ])('sends nothing for a card that %s meanwhile', async (_, change) => {
        const { store, stop } = await decision();
        store.answer(DECISION, 'confirm');
        store.messages.set([pmMessageFixture({ action: { ...DECISION, ...change } })]);
        await vi.advanceTimersByTimeAsync(UNDO_DURATION_MS);
        expect(api.tapCalls).toEqual([]);
        stop();
      });

      it('lets the owner’s own word send the decision instead', async () => {
        const { store, stop } = await decision();
        store.answer(DECISION, 'confirm');
        await store.send('одобряю TC-12', 'key', DECISION.id);
        await vi.advanceTimersByTimeAsync(UNDO_DURATION_MS);
        expect(api.sendCalls).toHaveLength(1);
        expect(api.tapCalls).toEqual([]);
        stop();
      });

      it('holds neither a no, nor another kind of card, nor a repeat after a failure', async () => {
        const { store, stop } = await decision();
        api.taps.splice(0, api.taps.length, failed('offline'), failed('offline'), failed('offline'));
        store.answer(DECISION, 'dismiss');
        expect(api.tapCalls).toEqual([`dismiss:${DECISION.id}`]);
        await vi.advanceTimersByTimeAsync(0);
        store.answer(DECISION, 'confirm');
        await vi.advanceTimersByTimeAsync(0);
        store.answer(chatActionFixture({ id: '01M6YSNJ00000000000000R009' }), 'confirm');
        expect(api.tapCalls.slice(1)).toEqual([
          `confirm:${DECISION.id}`,
          'confirm:01M6YSNJ00000000000000R009',
        ]);
        stop();
      });
    });

    it('keeps a refused tap’s reason, marks an expired card at once and re-reads a stale one', async () => {
      const { store, stop } = await watching();
      api.taps.push(refusedBy('action-expired'));
      await store.tap(CARD.id, 'confirm');
      expect(store.tapFailureOf(CARD.id)?.kind).toBe('action-expired');
      expect(store.stateOf(CARD)).toBe('expired');
      expect(api.actionCalls).toEqual([CARD.createdAt]);

      api.taps.push(refusedBy('action-stale'));
      api.actionReads.push(
        ok({
          actions: [chatActionFixture({ state: 'stale', changedAt: '2026-11-30T10:45:00.000Z' })],
          latestChangeAt: null,
        }),
      );
      await store.tap(CARD.id, 'dismiss');
      expect(api.actionCalls).toEqual([CARD.createdAt, CARD.createdAt]);
      expect(store.messages()[1]?.action?.state).toBe('stale');
      stop();
    });

    it('sends a confirmation with its card, and puts the action it ran on the card', async () => {
      const { store, stop } = await watching();
      api.sends.push(
        ok({
          message: ownerMessageFixture({ id: CHAT_FIXTURE_IDS.third, body: 'да' }),
          status: chatStatusFixture(),
          action: chatActionFixture({ state: 'executed', changedAt: '2026-11-30T10:45:00.000Z' }),
        }),
      );
      expect((await store.send('да', KEY, CARD.id)).ok).toBe(true);
      expect(api.sendCalls).toEqual([{ body: 'да', clientKey: KEY, confirms: CARD.id }]);
      expect(store.messages()[1]?.action?.state).toBe('executed');
      stop();
    });

    it('leaves no "not sent" row for a refused confirmation, but keeps a raced one for Retry with its card', async () => {
      const { store, stop } = await watching();
      api.sends.push(refusedBy('action-ended'));
      await store.send('да', KEY, CARD.id);
      expect(store.pending()).toEqual([]);
      expect(api.actionCalls).toEqual([CARD.createdAt, CARD.createdAt]);

      api.sends.push(refusedBy('action-conflict'));
      await store.send('да', KEY, CARD.id);
      expect(store.pending()).toMatchObject([{ state: 'failed', confirms: CARD.id }]);
      await store.retry(KEY);
      expect(api.sendCalls.at(-1)).toEqual({ body: 'да', clientKey: KEY, confirms: CARD.id });
      stop();
    });
  });

  // The space's banner and the board show the team's state from another store: the thread tells its host once.
  describe('teamChanged: a start, stop, pause or resume this screen learns of', () => {
    const AT = '2026-11-30T10:44:00.000Z';
    const ran = (
      id: string,
      kind: ChatActionDto['kind'] = 'team.pause',
      state: ChatActionDto['state'] = 'executed',
    ) => chatActionFixture({ id, kind, target: {}, text: null, state, changedAt: AT });
    const RAN_EARLIER = ran('01M6YSNJ00000000000000R001');
    const HISTORY = ownerMessageFixture({ id: CHAT_FIXTURE_IDS.second, body: 'пауза', action: RAN_EARLIER });

    async function opened(): Promise<{ store: ChatStore; stop: () => void }> {
      const store = setup();
      api.pages.push(pageOf([HISTORY], CHAT_FIXTURE_IDS.first));
      api.statuses.push(
        ok(
          chatStatusFixture({
            latestMessageId: CHAT_FIXTURE_IDS.second,
            actionsChangedAt: RAN_EARLIER.changedAt,
          }),
        ),
      );
      const stop = store.watch('team-console');
      await vi.advanceTimersByTimeAsync(0);
      return { store, stop };
    }

    beforeEach(() => {
      vi.setSystemTime(new Date('2026-11-30T10:45:00.000Z'));
    });

    it('stays still for history read on opening and by older(), and for a poll that brings nothing new', async () => {
      const { store, stop } = await opened();
      api.pages.push(
        pageOf([pmMessageFixture({ id: CHAT_FIXTURE_IDS.first, action: ran('01M6YSNJ00000000000000R000') })]),
      );
      await store.older();
      api.statuses.push(
        ok(
          chatStatusFixture({
            latestMessageId: CHAT_FIXTURE_IDS.second,
            actionsChangedAt: RAN_EARLIER.changedAt,
          }),
        ),
      );
      await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
      expect(store.teamChanged()).toBe(0);
      stop();
    });

    it('moves once for a command word that ran, and not for an ordinary message', async () => {
      const { store, stop } = await opened();
      const own = ran('01M6YSNJ00000000000000R002', 'team.resume');
      api.sends.push(
        ok({
          message: ownerMessageFixture({ id: CHAT_FIXTURE_IDS.third, body: 'продолжай' }),
          action: own,
          status: chatStatusFixture(),
        }),
      );
      await store.send('продолжай', KEY);
      expect(store.teamChanged()).toBe(1);
      // The same card read again by the next poll is not news.
      api.statuses.push(
        ok(chatStatusFixture({ latestMessageId: CHAT_FIXTURE_IDS.third, actionsChangedAt: AT })),
      );
      api.actionReads.push(ok({ actions: [own], latestChangeAt: AT }));
      await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
      await store.send('Как дела?', '01M6YSNJ00000000000000K002');
      expect(store.teamChanged()).toBe(1);
      stop();
    });

    it.each(['team-already-paused', 'team-not-paused', 'pause-changed'] as const)(
      'moves for a refusal that shows the screen is old: %s',
      async (reason) => {
        const { store, stop } = await opened();
        api.sends.push(
          ok({
            message: ownerMessageFixture({ id: CHAT_FIXTURE_IDS.third, body: 'пауза' }),
            commandRefused: { kind: 'team.pause', reason },
            status: chatStatusFixture(),
          }),
        );
        await store.send('пауза', KEY);
        expect(store.teamChanged()).toBe(1);
        stop();
      },
    );

    it('stays still for another refused command', async () => {
      const { store, stop } = await opened();
      api.sends.push(
        ok({
          message: ownerMessageFixture({ id: CHAT_FIXTURE_IDS.third, body: 'стоп' }),
          commandRefused: { kind: 'run.stop', reason: 'run-idle' },
          status: chatStatusFixture(),
        }),
      );
      await store.send('стоп', KEY);
      expect(store.teamChanged()).toBe(0);
      stop();
    });

    it('moves for a tapped card that ran, and not for a dismissed one or another kind', async () => {
      const { store, stop } = await opened();
      api.taps.push(ok(ran('01M6YSNJ00000000000000R003', 'team.pause', 'dismissed')));
      await store.tap('01M6YSNJ00000000000000R003', 'dismiss');
      api.taps.push(ok(ran('01M6YSNJ00000000000000R004', 'item.create')));
      await store.tap('01M6YSNJ00000000000000R004', 'confirm');
      expect(store.teamChanged()).toBe(0);
      api.taps.push(ok(ran('01M6YSNJ00000000000000R005', 'run.stop')));
      await store.tap('01M6YSNJ00000000000000R005', 'confirm');
      expect(store.teamChanged()).toBe(1);
      stop();
    });

    it('moves for a card confirmed by a message', async () => {
      const { store, stop } = await opened();
      api.sends.push(
        ok({
          message: ownerMessageFixture({ id: CHAT_FIXTURE_IDS.third, body: 'да' }),
          action: ran('01M6YSNJ00000000000000R006', 'run.start'),
          status: chatStatusFixture(),
        }),
      );
      await store.send('да', KEY, '01M6YSNJ00000000000000R006');
      expect(store.teamChanged()).toBe(1);
      stop();
    });

    it('moves for a receipt from another tab brought by the tail', async () => {
      const { store, stop } = await opened();
      api.statuses.push(
        ok(
          chatStatusFixture({
            latestMessageId: CHAT_FIXTURE_IDS.third,
            actionsChangedAt: RAN_EARLIER.changedAt,
          }),
        ),
      );
      api.pages.push(
        pageOf([
          ownerMessageFixture({
            id: CHAT_FIXTURE_IDS.third,
            body: 'пауза',
            action: ran('01M6YSNJ00000000000000R007'),
          }),
        ]),
      );
      await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
      expect(store.teamChanged()).toBe(1);
      stop();
    });

    it('moves for a receipt from another tab that is the first message of an empty thread', async () => {
      const store = setup();
      api.pages.push(pageOf([]));
      api.statuses.push(ok(chatStatusFixture()));
      const stop = store.watch('team-console');
      await vi.advanceTimersByTimeAsync(0);
      api.statuses.push(ok(chatStatusFixture({ latestMessageId: CHAT_FIXTURE_IDS.third })));
      api.pages.push(
        pageOf([
          ownerMessageFixture({
            id: CHAT_FIXTURE_IDS.third,
            body: 'пауза',
            action: ran('01M6YSNJ00000000000000R009'),
          }),
        ]),
      );
      await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
      expect(store.teamChanged()).toBe(1);
      stop();
    });

    it('moves for a card run elsewhere, brought by the changed-cards read', async () => {
      const { store, stop } = await opened();
      const later = '2026-11-30T10:44:30.000Z';
      api.statuses.push(
        ok(chatStatusFixture({ latestMessageId: CHAT_FIXTURE_IDS.second, actionsChangedAt: later })),
      );
      api.actionReads.push(
        ok({
          actions: [{ ...ran('01M6YSNJ00000000000000R008', 'team.resume'), changedAt: later }],
          latestChangeAt: later,
        }),
      );
      await vi.advanceTimersByTimeAsync(CHAT_IDLE_POLL_MS);
      expect(store.teamChanged()).toBe(1);
      stop();
    });
  });
});
