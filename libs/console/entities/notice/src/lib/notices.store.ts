import { DOCUMENT } from '@angular/common';
import { computed, inject, Injectable, signal } from '@angular/core';
import { IDLE_POLL_MS, pollWhileVisible } from '@console/shared/utils';
import type { AccountNoticeDto, AccountNoticeListDto } from '@shared/contracts';
import { noticeFailureOf, withAllNoticesRead, withNoticeRead, type NoticeFailure } from './notice.model';
import { NoticesApi } from './notices.api';

/**
 * - `loading` until the first read answered;
 * - `forbidden` — 403: this identity owns no account, so there is no inbox (the shell shows no bell);
 * - `error` — the first read failed (with `failure`); a later failed refresh keeps the list and sets `failure` only;
 * - `ready` with the notices (possibly none — the list's empty state).
 */
export type NoticesStatus = 'idle' | 'loading' | 'ready' | 'forbidden' | 'error';

/**
 * The owner's notice inbox (#793 slice 4) as the shell and the list read it: the Worker's list, its unread count and
 * the user's own read marks, kept in memory only. One instance for the app: the bell, the list and the Needs-you
 * banner (slice 5) show the same count. Never throws: every failure lands in `failure` or `actionFailure`.
 */
@Injectable({ providedIn: 'root' })
export class NoticesStore {
  private readonly api = inject(NoticesApi);
  private readonly document = inject(DOCUMENT);
  private reading: Promise<void> | null = null;
  /** The mark on its way, and how many were sent: a list read across one may still say «unread». */
  private marking: Promise<unknown> | null = null;
  private marksSent = 0;

  readonly status = signal<NoticesStatus>('idle');
  readonly notices = signal<readonly AccountNoticeDto[]>([]);
  readonly unreadCount = signal(0);
  /** Why the last read failed; cleared by a read that succeeds. */
  readonly failure = signal<NoticeFailure | null>(null);
  /** Why the last mark failed; cleared by the next mark. */
  readonly actionFailure = signal<NoticeFailure | null>(null);
  readonly refreshing = signal(false);
  readonly isMarking = signal(false);

  readonly hasUnread = computed(() => this.unreadCount() > 0);
  /** What the badge shows: the count once known, hidden while a stale count could mislead (UX note "Error"). */
  readonly badgeCount = computed<number | null>(() =>
    this.status() === 'ready' && this.failure() === null ? this.unreadCount() : null,
  );

  /** The first read, once; later callers share the read in flight. */
  ready(): Promise<void> {
    return this.status() === 'idle' ? this.refresh() : (this.reading ?? Promise.resolve());
  }

  /**
   * Keeps the badge current for the shell (#793 slice 5): reads now, on each return to the front and every
   * `IDLE_POLL_MS` while visible — a push may have landed while the app was in the background. Once the Worker says
   * this identity owns no account (`forbidden`) nothing more is read. Returns the stop.
   */
  start(): () => void {
    return pollWhileVisible(
      this.document,
      () => (this.status() === 'forbidden' ? Promise.resolve() : this.refresh()),
      () => IDLE_POLL_MS,
    );
  }

  /** One read of the inbox. Concurrent calls share it. Never throws. */
  refresh(): Promise<void> {
    this.reading ??= this.read().finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  /**
   * Marks one notice read for this user: the list and the count follow on the Worker's 204. A 404 means the notice
   * is no longer this user's; it leaves the list and the inbox is read again. Returns whether the mark took.
   */
  async markRead(id: string): Promise<boolean> {
    const notice = this.notices().find((row) => row.id === id);
    if (notice === undefined || notice.readAt !== null) {
      return notice !== undefined;
    }
    return this.mark(
      () => this.api.markRead(id),
      () => {
        this.notices.update((rows) => withNoticeRead(rows, id, new Date().toISOString()));
        this.unreadCount.update((count) => Math.max(0, count - 1));
      },
      (failure) => {
        if (failure.kind === 'not-found') {
          this.notices.update((rows) => rows.filter((row) => row.id !== id));
          // The count came from the Worker; it decides again what this user still sees.
          this.refresh().catch(() => undefined);
        }
      },
    );
  }

  /** Marks everything unread read for this user; the Worker's count is what was marked. */
  async markAllRead(): Promise<boolean> {
    if (this.unreadCount() === 0 && !this.notices().some((row) => row.readAt === null)) {
      return true;
    }
    return this.mark(
      () => this.api.markAllRead(),
      () => {
        this.notices.update((rows) => withAllNoticesRead(rows, new Date().toISOString()));
        this.unreadCount.set(0);
      },
    );
  }

  private async mark(
    call: () => Promise<unknown>,
    applied: () => void,
    failed?: (failure: NoticeFailure) => void,
  ): Promise<boolean> {
    if (this.isMarking()) {
      return false;
    }
    this.isMarking.set(true);
    this.actionFailure.set(null);
    try {
      this.marksSent += 1;
      this.marking = call().then(applied);
      await this.marking;
      return true;
    } catch (error: unknown) {
      const failure = noticeFailureOf(error);
      this.actionFailure.set(failure);
      failed?.(failure);
      return false;
    } finally {
      this.marking = null;
      this.isMarking.set(false);
    }
  }

  /** The Worker's list as of after every mark sent so far: an older one would put a read notice back to unread. */
  private async listAfterMarks(): Promise<AccountNoticeListDto> {
    for (;;) {
      const sent = this.marksSent;
      const list = await this.api.list();
      if (sent === this.marksSent && this.marking === null) {
        return list;
      }
      // How the mark ended is `mark`'s to say.
      await Promise.allSettled([this.marking]);
    }
  }

  private async read(): Promise<void> {
    if (this.status() === 'ready') {
      this.refreshing.set(true);
    } else {
      this.status.set('loading');
    }
    try {
      const list = await this.listAfterMarks();
      this.notices.set(list.notices);
      this.unreadCount.set(list.unreadCount);
      this.failure.set(null);
      this.status.set('ready');
    } catch (error: unknown) {
      const failure = noticeFailureOf(error);
      this.failure.set(failure);
      if (this.status() !== 'ready') {
        this.status.set(failure.kind === 'forbidden' ? 'forbidden' : 'error');
      }
    } finally {
      this.refreshing.set(false);
    }
  }
}
