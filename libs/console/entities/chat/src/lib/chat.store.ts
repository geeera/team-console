import { DOCUMENT } from '@angular/common';
import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { UNDO_DURATION_MS } from '@console/shared/ui';
import { IDLE_POLL_MS, LIVE_POLL_MS, startVisiblePoll, type VisiblePoll } from '@console/shared/utils';
import {
  CHAT_ACTIONS_PAGE_MAX,
  CHAT_PAGE_DEFAULT,
  type AttachmentDto,
  isChatActionUnderstood,
  isChatDecisionKind,
  isChatRunKind,
  type ChatActionDto,
  type ChatActionViewState,
  type ChatCommandRefusal,
  type ChatCommandRefusedDto,
  type ChatMessageDto,
  type ChatSendDto,
  type ChatStatusDto,
} from '@shared/contracts';
import {
  chatActionStateAt,
  earliestChatActionOf,
  newestOpenProposalOf,
  nextChatActionExpiryOf,
  withChatActions,
} from './chat-action.model';
import { closesChatCard, endsChatConfirmation, type ChatFailure, type ChatResult } from './chat-failure';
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
  /** The proposal card this send answers (ADR 0011 d.9); a Retry sends it again with the same card. */
  readonly confirms?: string;
  /** The files it carries (#1555), in their order: shown on its row, and sent again by a Retry. */
  readonly files: readonly AttachmentDto[];
  readonly state: 'sending' | 'failed';
  readonly failure: ChatFailure | null;
  readonly startedAt: string;
}

const LIVE_WAKES = new Set<ChatStatusDto['wake']>(['queued', 'running']);

/** Refusals that mean the team state on screen is old: the Worker saw another pause than the owner did. */
const STALE_TEAM_REFUSALS: ReadonlySet<ChatCommandRefusal> = new Set([
  'team-already-paused',
  'team-not-paused',
  'pause-changed',
]);

/** The run and team cards among `actions` that ran. */
function ranRunActionsOf(actions: readonly (ChatActionDto | undefined)[]): ChatActionDto[] {
  return actions.filter(
    (action): action is ChatActionDto =>
      action !== undefined && action.state === 'executed' && isChatRunKind(action.kind),
  );
}

/** A tap on a card on its way: which answer the owner gave. */
export type ChatActionTap = 'confirm' | 'dismiss';

/** A held decision leaves at least this long before its card expires, so the wait never costs the answer. */
export const CHAT_HOLD_EXPIRY_MARGIN_MS = 5_000;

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
 *
 * Action cards (#1553) ride on the messages that carry them. When the status's `actionsChangedAt` moves past the
 * last change read, the changed cards are read (`GET …/chat/actions?changedSince=`, paged while a page is full) and
 * put on their messages; an open proposal turns `expired` on screen at its `expiresAt` by one timer, without a read.
 *
 * A tapped yes on a decision card waits here for `UNDO_DURATION_MS` before it is sent, so the owner can take it back
 * (`answer`, `undoHeld`). It leaves sooner when the page is hidden or closed or the thread is left: a phone may end a
 * hidden page without another event. If that last send does not arrive, the card is still open on the next visit.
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
  /** The status poll of the thread on screen; asked again when a turn goes live between two reads. */
  private poll: VisiblePoll | null = null;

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
  /**
   * Where `wakeFailure` came from (#1644): `status` — a status read that did not answer, which says nothing about the
   * PM's turn; `wake` — the wake itself (Retry, or the wake of a stale status) was refused. `null` with no failure.
   */
  readonly wakeFailureFrom = signal<'status' | 'wake' | null>(null);
  readonly isWaking = signal(false);
  /** A send the Worker refused with 403: a member reads the chat and never writes it, so the composer goes. */
  readonly writeRefused = signal(false);
  /**
   * Moves once each time this screen learns of a start, stop, pause or resume that ran — by a word, a tap, a confirming
   * send, or a poll that brought one from another tab — or of a refusal that shows the team state on screen is old. The
   * host refreshes what else shows the team's state. History read on opening or by `older()` never moves it.
   */
  readonly teamChanged = signal(0);
  /** The run and team cards known to have run, so each moves `teamChanged` once. */
  private ranRunActions = new Set<string>();
  private readonly pendingByKey = signal<ReadonlyMap<string, PendingSend>>(new Map());
  /**
   * Confirmations that left the pending list refused rather than stored, by client key: a send that vanishes from
   * `pending()` either landed or sits here, so the composer keeps its text for a refusal (PR #1590).
   */
  private readonly refusedByKey = signal<ReadonlyMap<string, ChatFailure>>(new Map());
  /** The clock the cards' expiry is read against; moved by the timer of the soonest open proposal. */
  private readonly now = signal(Date.now());
  /** Cards the Worker answered as expired while this clock still had time left on them. */
  private readonly expiredIds = signal<ReadonlySet<string>>(new Set());
  /** The newest card change read through `…/chat/actions`; with the cards held, where the next read starts. */
  private actionCursor: string | null = null;
  /** Decisions the owner tapped that have not been sent yet, by card id, with the timer that sends each. */
  private readonly heldById = signal<ReadonlyMap<string, ReturnType<typeof setTimeout>>>(new Map());
  /** Cards the owner answered with a button here, unless the answer failed and the card stayed open. */
  private readonly answeredIds = new Set<string>();
  private readonly tapsById = signal<ReadonlyMap<string, ChatActionTap>>(new Map());
  /**
   * The owner's command words the Worker stored but ran nothing for (#1553 slice 3), by message id, with why. The
   * Worker keeps no record of a refusal, so the line under the message lasts as long as this screen holds the thread.
   */
  private readonly commandRefusals = signal<ReadonlyMap<string, ChatCommandRefusedDto>>(new Map());
  private readonly tapFailuresById = signal<ReadonlyMap<string, ChatFailure>>(new Map());

  readonly hasOlder = computed(() => this.nextCursor() !== null);
  readonly pending = computed(() =>
    [...this.pendingByKey().values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
  );
  readonly isSending = computed(() => this.pending().some((send) => send.state === 'sending'));
  readonly isLive = computed(() => {
    const wake = this.wake();
    return wake !== null && LIVE_WAKES.has(wake.wake);
  });
  /** The newest card on screen still open as a proposal, of any confirm path: the composer's chip reads this. */
  readonly newestOpenProposal = computed(() =>
    newestOpenProposalOf(this.messages(), this.now(), this.expiredIds()),
  );

  constructor() {
    effect((onCleanup) => {
      const at = nextChatActionExpiryOf(this.messages(), this.now(), this.expiredIds());
      if (at === null) {
        return;
      }
      const timer = setTimeout(() => this.now.set(Date.now()), Math.max(0, at - Date.now()));
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** The state `action` shows now: a proposal past its time is `expired` without a read. */
  stateOf(action: ChatActionDto): ChatActionViewState {
    return chatActionStateAt(action, this.now(), this.expiredIds());
  }

  /** The tap on its way for card `id`, else `null`. */
  tapOf(id: string): ChatActionTap | null {
    return this.tapsById().get(id) ?? null;
  }

  /** Whether the owner's yes on decision card `id` still waits here and can be taken back. */
  isHeld(id: string): boolean {
    return this.heldById().has(id);
  }

  /** The owner's button answer to card `id` waits to be sent or is on its way, so nothing else should ask for one. */
  isAnswering(id: string): boolean {
    return this.isHeld(id) || this.tapOf(id) !== null;
  }

  /** Card `id` closed on the owner's own button here, not by itself. */
  wasAnsweredHere(id: string): boolean {
    return this.answeredIds.has(id);
  }

  /** Why the last tap on card `id` did not go through, until the next tap. */
  tapFailureOf(id: string): ChatFailure | null {
    return this.tapFailuresById().get(id) ?? null;
  }

  /** Reads `slug`'s thread now and keeps its status fresh until the returned function is called. */
  watch(slug: string): () => void {
    this.reset(slug);
    this.firstLoad = this.loadFirst(this.ticket);
    const poll = startVisiblePoll(
      this.document,
      async () => this.refreshStatus(),
      (visibility) => {
        if (visibility === 'hidden') {
          return null;
        }
        return this.isLive() || this.isSending() ? CHAT_LIVE_POLL_MS : CHAT_IDLE_POLL_MS;
      },
      { runAtStart: true },
    );
    this.poll = poll;
    const view = this.document.defaultView;
    const sendHeld = (): void => this.sendAllHeld();
    const onVisibility = (): void => {
      if (this.document.visibilityState === 'hidden') {
        sendHeld();
      }
    };
    this.document.addEventListener('visibilitychange', onVisibility);
    view?.addEventListener('pagehide', sendHeld);
    return () => {
      this.document.removeEventListener('visibilitychange', onVisibility);
      view?.removeEventListener('pagehide', sendHeld);
      sendHeld();
      poll.stop();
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
    this.noteRanActions(
      read.value.messages.map((message) => message.action),
      false,
    );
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
      this.wakeFailureFrom.set('status');
      return;
    }
    this.wakeFailure.set(null);
    this.wakeFailureFrom.set(null);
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
    if (ticket === this.ticket && this.status() === 'ready') {
      await this.syncActions(slug, ticket, read.value.actionsChangedAt ?? null);
    }
    if (ticket === this.ticket) {
      this.healStale(read.value);
    }
  }

  /**
   * Posts `body` under `clientKey`; the same key resent carries the same text, so the Worker answers the first row.
   * The message shows as "sending" at once and as the Worker's row on 201/200; a failed send stays as "not sent"
   * with the failure. Answers the result so the composer clears its draft only on success. With `confirms` the send
   * answers that card: a refusal that stored nothing and would be refused again leaves no "not sent" row (the text
   * stays in the composer) and brings the card up to date. A refusal over `files` leaves no row either: the files have
   * to be uploaded again, which is the composer's.
   */
  async send(
    body: string,
    clientKey: string,
    confirms?: string,
    files: readonly AttachmentDto[] = [],
  ): Promise<ChatResult<ChatSendDto>> {
    const slug = this.slug();
    if (slug === null) {
      return { ok: false, failure: { kind: 'error', slug: null, field: null, retryAfterSeconds: null } };
    }
    if (confirms !== undefined) {
      // The owner's own word sends the decision now; the tap still waiting for the same card would send it twice.
      this.release(confirms);
    }
    const ticket = this.ticket;
    // A retried send keeps its first place among the pending ones, so a failure never reorders them.
    const startedAt = this.pendingByKey().get(clientKey)?.startedAt ?? new Date().toISOString();
    const send = { clientKey, body, files, startedAt, ...(confirms === undefined ? {} : { confirms }) };
    this.setPending({ ...send, state: 'sending', failure: null });
    const result = await this.api.send(
      slug,
      body,
      clientKey,
      confirms,
      files.map((file) => file.id),
    );
    if (ticket !== this.ticket) {
      return result;
    }
    if (!result.ok) {
      if (result.failure.kind === 'forbidden') {
        this.writeRefused.set(true);
      }
      if (result.failure.kind === 'files-refused') {
        this.refuse(clientKey, result.failure);
        return result;
      }
      if (confirms !== undefined && endsChatConfirmation(result.failure)) {
        this.refuse(clientKey, result.failure);
        await this.afterCardRefusal(slug, ticket, confirms, result.failure);
        return result;
      }
      this.setPending({ ...send, state: 'failed', failure: result.failure });
      return result;
    }
    this.dropPending(clientKey);
    const refused = result.value.commandRefused;
    if (refused !== undefined) {
      this.commandRefusals.update((held) => new Map(held).set(result.value.message.id, refused));
      if (STALE_TEAM_REFUSALS.has(refused.reason)) {
        this.teamChanged.update((n) => n + 1);
      }
    }
    this.noteRanActions([result.value.action], true);
    this.messages.update((held) => {
      const next = merged(held, [result.value.message]);
      return result.value.action === undefined ? next : withChatActions(next, [result.value.action]);
    });
    this.wake.set(result.value.status);
    this.poll?.reschedule();
    if (this.status() !== 'ready') {
      this.status.set('ready');
    }
    return result;
  }

  /** The send is over without a stored row; the composer that made it finds out why through `takeRefusal`. */
  private refuse(clientKey: string, failure: ChatFailure): void {
    this.refusedByKey.update((held) => new Map(held).set(clientKey, failure));
    this.dropPending(clientKey);
  }

  /** The owner deleted file `id` of `messageId`: `change` gives the file as it is now, without another read. */
  updateFile(messageId: string, id: string, change: <T extends AttachmentDto>(file: T) => T): void {
    this.messages.update((held) =>
      held.map((message) =>
        message.id === messageId && message.attachments !== undefined
          ? {
              ...message,
              attachments: message.attachments.map((file) => (file.id === id ? change(file) : file)),
            }
          : message,
      ),
    );
  }

  /** Why the owner's command word in `messageId` ran nothing, while this screen holds the thread. */
  commandRefusalOf(messageId: string): ChatCommandRefusedDto | null {
    return this.commandRefusals().get(messageId) ?? null;
  }

  /**
   * Why the send under `clientKey` left the pending list without being stored, once: the record is gone after this
   * read. `null` when it landed, or was never refused.
   */
  takeRefusal(clientKey: string): ChatFailure | null {
    const failure = this.refusedByKey().get(clientKey) ?? null;
    if (failure !== null) {
      this.refusedByKey.update((held) => without(held, clientKey));
    }
    return failure;
  }

  /** Resends a failed send with its own key, text, card and files, so the Worker stores one row however often this is tapped. */
  async retry(clientKey: string): Promise<void> {
    const pending = this.pendingByKey().get(clientKey);
    if (pending === undefined || pending.state === 'sending') {
      return;
    }
    await this.send(pending.body, clientKey, pending.confirms, pending.files);
  }

  /**
   * The owner's answer on a card. A yes to a decision is held first, so it can be taken back; everything else, and a
   * decision sent again after a failure, goes at once.
   */
  answer(action: ChatActionDto, tap: ChatActionTap): void {
    if (this.isHeld(action.id) || this.tapOf(action.id) !== null) {
      return;
    }
    if (tap === 'dismiss' || !isChatDecisionKind(action.kind) || this.tapFailureOf(action.id) !== null) {
      void this.tap(action.id, tap);
      return;
    }
    const left = Date.parse(action.expiresAt) - Date.now() - CHAT_HOLD_EXPIRY_MARGIN_MS;
    const timer = setTimeout(
      () => this.sendHeld(action.id, false),
      Math.max(0, Math.min(UNDO_DURATION_MS, left)),
    );
    this.heldById.update((held) => new Map(held).set(action.id, timer));
  }

  /** Takes a held decision back: nothing was sent, the card is open as before. */
  undoHeld(id: string): void {
    this.release(id);
  }

  private release(id: string): boolean {
    const timer = this.heldById().get(id);
    if (timer === undefined) {
      return false;
    }
    clearTimeout(timer);
    this.heldById.update((held) => without(held, id));
    return true;
  }

  /** Sends a held decision, unless its card has closed meanwhile or no longer shows what it decides. */
  private sendHeld(id: string, keepalive: boolean): void {
    if (!this.release(id)) {
      return;
    }
    const action = this.messages().find((message) => message.action?.id === id)?.action;
    if (action && this.stateOf(action) === 'proposed' && isChatActionUnderstood(action)) {
      void this.tap(id, 'confirm', { keepalive });
    }
  }

  private sendAllHeld(): void {
    for (const id of [...this.heldById().keys()]) {
      this.sendHeld(id, true);
    }
  }

  /**
   * The owner's tap on card `id`: runs it (`confirm`) or ends it (`dismiss`); one tap per card at a time. The card
   * shows the Worker's answer, or the refusal with the card brought up to date. Never throws.
   */
  async tap(
    id: string,
    tap: ChatActionTap,
    options: { readonly keepalive?: boolean } = {},
  ): Promise<ChatResult<ChatActionDto>> {
    const slug = this.slug();
    if (slug === null || this.tapOf(id) !== null) {
      return { ok: false, failure: { kind: 'error', slug: null, field: null, retryAfterSeconds: null } };
    }
    const ticket = this.ticket;
    this.answeredIds.add(id);
    this.tapsById.update((held) => new Map(held).set(id, tap));
    this.tapFailuresById.update((held) => without(held, id));
    const result =
      tap === 'confirm' ? await this.api.confirm(slug, id, options) : await this.api.dismiss(slug, id);
    if (ticket !== this.ticket) {
      return result;
    }
    this.tapsById.update((held) => without(held, id));
    if (result.ok) {
      this.noteRanActions([result.value], true);
      this.messages.update((held) => withChatActions(held, [result.value]));
      return result;
    }
    if (!closesChatCard(result.failure)) {
      this.answeredIds.delete(id);
    }
    this.tapFailuresById.update((held) => new Map(held).set(id, result.failure));
    await this.afterCardRefusal(slug, ticket, id, result.failure);
    return result;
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
        this.wakeFailureFrom.set(null);
        this.poll?.reschedule();
      } else {
        this.wakeFailure.set(read.failure);
        this.wakeFailureFrom.set('wake');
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
    this.wakeFailureFrom.set(null);
    this.isWaking.set(false);
    this.writeRefused.set(false);
    this.pendingByKey.set(new Map());
    this.expiredIds.set(new Set());
    this.actionCursor = null;
    this.tapsById.set(new Map());
    this.answeredIds.clear();
    // Untracked: the thread calls `watch` inside an effect, which would otherwise run again on this very write.
    for (const timer of untracked(this.heldById).values()) {
      clearTimeout(timer);
    }
    this.heldById.set(new Map());
    this.commandRefusals.set(new Map());
    this.tapFailuresById.set(new Map());
    this.ranRunActions = new Set();
  }

  /** The newest page; `isNews` when it is read because the thread moved (an empty thread's tail), not on opening. */
  private async loadFirst(ticket: number, isNews = false): Promise<void> {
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
    this.noteRanActions(
      read.value.messages.map((message) => message.action),
      isNews,
    );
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
        await this.loadFirst(ticket, true);
        return;
      }
      const read = await this.api.page(slug, { after: newest.id });
      if (ticket !== this.ticket || !read.ok) {
        return;
      }
      this.noteRanActions(
        read.value.messages.map((message) => message.action),
        true,
      );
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

  /**
   * Reads the cards changed at or after the cursor, when the status says a change is newer, and puts them on their
   * messages. The cursor moves only with what this read returned: a card that came on a newer message may be newer
   * than a change to an older card not read yet (a replaced proposal), so the cards held never move it. Before the
   * first read it is the oldest card's creation, since no change of a card held can be older. With no card held there
   * is nothing to bring up to date: the cursor takes the status's value, and a card that arrives later on its message is
   * as current as its read. `force` reads even when the status did not move (after a refusal).
   */
  private async syncActions(
    slug: string,
    ticket: number,
    changedAt: string | null,
    force = false,
  ): Promise<void> {
    let since = this.actionCursor ?? earliestChatActionOf(this.messages());
    if (since === null) {
      this.actionCursor = changedAt;
      return;
    }
    if (!force && this.actionCursor !== null && (changedAt === null || changedAt <= since)) {
      return;
    }
    for (;;) {
      const read = await this.api.actions(slug, since);
      if (ticket !== this.ticket || !read.ok) {
        return;
      }
      const { actions } = read.value;
      this.noteRanActions(actions, true);
      this.messages.update((messages) => withChatActions(messages, actions));
      const last = actions.at(-1);
      this.actionCursor = last?.changedAt ?? since;
      // The bound is inclusive: a full page that ends where it began cannot move on, so it stops rather than loop.
      if (actions.length < CHAT_ACTIONS_PAGE_MAX || last === undefined || last.changedAt === since) {
        return;
      }
      since = last.changedAt;
    }
  }

  /** After a refused tap or confirming send: an expired card says so at once, a closed one is read again. */
  private async afterCardRefusal(
    slug: string,
    ticket: number,
    id: string,
    failure: ChatFailure,
  ): Promise<void> {
    if (failure.kind === 'action-expired') {
      this.expiredIds.update((held) => new Set(held).add(id));
    } else if (closesChatCard(failure)) {
      await this.syncActions(slug, ticket, null, true);
    }
  }

  /** Records the run and team cards that ran; with `isNews`, moves `teamChanged` once for any not known before. */
  private noteRanActions(actions: readonly (ChatActionDto | undefined)[], isNews: boolean): void {
    let isNew = false;
    for (const action of ranRunActionsOf(actions)) {
      if (!this.ranRunActions.has(action.id)) {
        this.ranRunActions.add(action.id);
        isNew = true;
      }
    }
    if (isNew && isNews) {
      this.teamChanged.update((n) => n + 1);
    }
  }

  private setPending(send: PendingSend): void {
    this.pendingByKey.update((held) => new Map(held).set(send.clientKey, send));
  }

  private dropPending(clientKey: string): void {
    this.pendingByKey.update((held) => without(held, clientKey));
  }
}

function without<V>(map: ReadonlyMap<string, V>, key: string): ReadonlyMap<string, V> {
  if (!map.has(key)) {
    return map;
  }
  const next = new Map(map);
  next.delete(key);
  return next;
}
