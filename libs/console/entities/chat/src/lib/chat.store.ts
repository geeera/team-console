import { DOCUMENT } from '@angular/common';
import { computed, inject, Injectable, signal } from '@angular/core';
import { IDLE_POLL_MS, LIVE_POLL_MS, pollWhileVisible } from '@console/shared/utils';
import {
  CHAT_PAGE_DEFAULT,
  type ChatMessageDto,
  type ChatSendDto,
  type ChatStatusDto,
} from '@shared/contracts';
import type { ChatFailure, ChatResult } from './chat-failure';
import { ChatApi } from './chat.api';

/** While the PM's turn is live (queued or running) or a send is on its way, the status is read this often. */
export const CHAT_LIVE_POLL_MS = LIVE_POLL_MS;
/** Otherwise a read a minute notices a reply that arrived without this screen being told. */
export const CHAT_IDLE_POLL_MS = IDLE_POLL_MS;

/**
 * - `loading` until the first page answered;
 * - `forbidden` — 403: this identity may not read the project's chat;
 * - `error` — the first page failed (with `failure`); a later failed read keeps the thread and sets `failure` only;
 * - `ready` with the messages (possibly none — the empty thread).
 */
export type ChatThreadStatus = 'idle' | 'loading' | 'ready' | 'forbidden' | 'error';

export type OlderPageStatus = 'idle' | 'loading' | 'error';

/** A send on its way or one that did not arrive, shown under the thread until the Worker's row replaces it. */
export interface PendingSend {
  readonly clientKey: string;
  readonly body: string;
  readonly state: 'sending' | 'failed';
  readonly failure: ChatFailure | null;
  readonly startedAt: string;
}

const LIVE_WAKES = new Set<ChatStatusDto['wake']>(['queued', 'running']);

/** Ascending by id (ULIDs are time-ordered), each id once: the thread's order is the Worker's. */
function merged(held: readonly ChatMessageDto[], incoming: readonly ChatMessageDto[]): ChatMessageDto[] {
  const byId = new Map(held.map((message) => [message.id, message]));
  for (const message of incoming) {
    byId.set(message.id, message);
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * One project's PM chat as the screen shows it (#17, ADR 0011): the thread ascending by id, older pages on demand,
 * the PM's turn polled while the page is visible (`CHAT_LIVE_POLL_MS` with a turn live or a send pending,
 * `CHAT_IDLE_POLL_MS` otherwise), the tail read only when the status says the newest message moved, the sends on
 * their way keyed by `clientKey`, and the one wake a `stale` status asks for (ADR 0011 decision 3, layer 2). Provided
 * per view, so two threads never share a project. Kept in memory only.
 */
@Injectable()
export class ChatStore {
  private readonly api = inject(ChatApi);
  private readonly document = inject(DOCUMENT);
  private ticket = 0;
  /** The stale status already answered with a wake; a wake is never repeated for the same thread state. */
  private staleWoken: string | null = null;
  /** The first page on its way: a status that answers before it waits, so the tail is never read twice. */
  private firstLoad: Promise<void> = Promise.resolve();

  readonly slug = signal<string | null>(null);
  readonly status = signal<ChatThreadStatus>('idle');
  readonly failure = signal<ChatFailure | null>(null);
  readonly messages = signal<readonly ChatMessageDto[]>([]);
  /** The id to read older messages before; `null` at the start of the thread. */
  readonly nextCursor = signal<string | null>(null);
  readonly olderStatus = signal<OlderPageStatus>('idle');
  /** The PM's turn as last read; `null` until the first status answered. */
  readonly wake = signal<ChatStatusDto | null>(null);
  readonly wakeFailure = signal<ChatFailure | null>(null);
  readonly isWaking = signal(false);
  /** A send the Worker refused with 403: a member reads the chat and never writes it, so the composer goes. */
  readonly writeRefused = signal(false);
  private readonly pendingByKey = signal<ReadonlyMap<string, PendingSend>>(new Map());

  readonly hasOlder = computed(() => this.nextCursor() !== null);
  readonly pending = computed(() =>
    [...this.pendingByKey().values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
  );
  readonly isSending = computed(() => this.pending().some((send) => send.state === 'sending'));
  readonly isLive = computed(() => {
    const wake = this.wake();
    return wake !== null && LIVE_WAKES.has(wake.wake);
  });

  /** Reads `slug`'s thread now and keeps its status fresh until the returned function is called. */
  watch(slug: string): () => void {
    this.reset(slug);
    this.firstLoad = this.loadFirst(this.ticket);
    const stop = pollWhileVisible(
      this.document,
      async () => this.refreshStatus(),
      () => (this.isLive() || this.isSending() ? CHAT_LIVE_POLL_MS : CHAT_IDLE_POLL_MS),
    );
    return () => {
      stop();
      // A read still on its way must not land in the next project's view.
      this.ticket += 1;
    };
  }

  /** The page before `nextCursor`, kept in front of what is held. Never throws. */
  async older(): Promise<void> {
    const slug = this.slug();
    const before = this.nextCursor();
    if (slug === null || before === null || this.olderStatus() === 'loading') {
      return;
    }
    const ticket = this.ticket;
    this.olderStatus.set('loading');
    const read = await this.api.page(slug, { before });
    if (ticket !== this.ticket) {
      return;
    }
    if (!read.ok) {
      this.olderStatus.set('error');
      return;
    }
    this.messages.update((held) => merged(held, read.value.messages));
    this.nextCursor.set(read.value.nextCursor);
    this.olderStatus.set('idle');
  }

  /** One read of the PM's turn, then the tail if the newest message moved. Never throws. */
  async refreshStatus(): Promise<void> {
    const slug = this.slug();
    if (slug === null) {
      return;
    }
    const ticket = this.ticket;
    const read = await this.api.status(slug);
    if (ticket !== this.ticket) {
      return;
    }
    if (!read.ok) {
      this.wakeFailure.set(read.failure);
      return;
    }
    this.wakeFailure.set(null);
    this.wake.set(read.value);
    await this.firstLoad;
    if (ticket !== this.ticket) {
      return;
    }
    if (this.status() === 'error') {
      await this.loadFirst(ticket);
    } else if (this.status() === 'ready' && this.hasMoved(read.value.latestMessageId)) {
      await this.tail(slug, ticket);
    }
    if (ticket === this.ticket) {
      this.healStale(read.value);
    }
  }

  /**
   * Posts `body` under `clientKey`; the same key resent carries the same text, so the Worker answers the first row.
   * The message shows as "sending" at once and as the Worker's row on 201/200; a failed send stays as "not sent"
   * with the failure. Answers the result so the composer clears its draft only on success.
   */
  async send(body: string, clientKey: string): Promise<ChatResult<ChatSendDto>> {
    const slug = this.slug();
    if (slug === null) {
      return { ok: false, failure: { kind: 'error', slug: null, field: null, retryAfterSeconds: null } };
    }
    const ticket = this.ticket;
    // A retried send keeps its first place among the pending ones, so a failure never reorders them.
    const startedAt = this.pendingByKey().get(clientKey)?.startedAt ?? new Date().toISOString();
    this.setPending({ clientKey, body, state: 'sending', failure: null, startedAt });
    const result = await this.api.send(slug, body, clientKey);
    if (ticket !== this.ticket) {
      return result;
    }
    if (!result.ok) {
      if (result.failure.kind === 'forbidden') {
        this.writeRefused.set(true);
      }
      this.setPending({
        clientKey,
        body,
        state: 'failed',
        failure: result.failure,
        startedAt,
      });
      return result;
    }
    this.pendingByKey.update((held) => {
      const next = new Map(held);
      next.delete(clientKey);
      return next;
    });
    this.messages.update((held) => merged(held, [result.value.message]));
    this.wake.set(result.value.status);
    if (this.status() !== 'ready') {
      this.status.set('ready');
    }
    return result;
  }

  /** Resends a failed send with its own key and text, so the Worker stores one row however often this is tapped. */
  async retry(clientKey: string): Promise<void> {
    const pending = this.pendingByKey().get(clientKey);
    if (pending === undefined || pending.state === 'sending') {
      return;
    }
    await this.send(pending.body, clientKey);
  }

  /** The owner's Retry on a failed turn, and the one wake of a stale status. Never throws. */
  async wakePm(): Promise<void> {
    const slug = this.slug();
    if (slug === null || this.isWaking()) {
      return;
    }
    const ticket = this.ticket;
    this.isWaking.set(true);
    try {
      const read = await this.api.wake(slug);
      if (ticket !== this.ticket) {
        return;
      }
      if (read.ok) {
        this.wake.set(read.value);
        this.wakeFailure.set(null);
      } else {
        this.wakeFailure.set(read.failure);
      }
    } finally {
      if (ticket === this.ticket) {
        this.isWaking.set(false);
      }
    }
  }

  private reset(slug: string): void {
    this.ticket += 1;
    this.staleWoken = null;
    this.slug.set(slug);
    this.status.set('loading');
    this.failure.set(null);
    this.messages.set([]);
    this.nextCursor.set(null);
    this.olderStatus.set('idle');
    this.wake.set(null);
    this.wakeFailure.set(null);
    this.isWaking.set(false);
    this.writeRefused.set(false);
    this.pendingByKey.set(new Map());
  }

  private async loadFirst(ticket: number): Promise<void> {
    const slug = this.slug();
    if (slug === null) {
      return;
    }
    const read = await this.api.page(slug);
    if (ticket !== this.ticket) {
      return;
    }
    if (!read.ok) {
      this.failure.set(read.failure);
      if (this.status() !== 'ready') {
        this.status.set(read.failure.kind === 'forbidden' ? 'forbidden' : 'error');
      }
      return;
    }
    this.messages.update((held) => merged(held, read.value.messages));
    this.nextCursor.set(read.value.nextCursor);
    this.failure.set(null);
    this.status.set('ready');
  }

  /** Whether the Worker holds a message newer than the newest one here (ULIDs compare as time). */
  private hasMoved(latestMessageId: string | null): boolean {
    if (latestMessageId === null) {
      return false;
    }
    const newest = this.messages().at(-1);
    return newest === undefined || latestMessageId > newest.id;
  }

  /** The messages after the newest held one; pages on while the Worker's page is full. */
  private async tail(slug: string, ticket: number): Promise<void> {
    for (;;) {
      const newest = this.messages().at(-1);
      if (newest === undefined) {
        await this.loadFirst(ticket);
        return;
      }
      const read = await this.api.page(slug, { after: newest.id });
      if (ticket !== this.ticket || !read.ok) {
        return;
      }
      this.messages.update((held) => merged(held, read.value.messages));
      if (read.value.messages.length < CHAT_PAGE_DEFAULT) {
        return;
      }
    }
  }

  /**
   * ADR 0011 decision 3, layer 2: messages wait, nothing is live and the last job finished, so the console asks
   * for a wake — once per such status. The key is the thread state the status describes; a repeat of the same status
   * (the wake refused, the role off) is never answered twice, and a loop is impossible.
   */
  private healStale(status: ChatStatusDto): void {
    if (status.wake !== 'stale') {
      return;
    }
    const key = `${status.latestMessageId ?? ''}|${status.job?.id ?? ''}`;
    if (this.staleWoken === key) {
      return;
    }
    this.staleWoken = key;
    void this.wakePm();
  }

  private setPending(send: PendingSend): void {
    this.pendingByKey.update((held) => new Map(held).set(send.clientKey, send));
  }
}
