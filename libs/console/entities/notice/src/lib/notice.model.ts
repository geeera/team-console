import { HttpErrorResponse } from '@angular/common/http';
import { httpProblemOf, isAccessSessionExpired } from '@console/shared/api';
import type { AccountNoticeDto } from '@shared/contracts';
import { UnexpectedNoticeResponse } from './notices.api';

/**
 * Why a notices call did not succeed, as the shell words it (#793; UX note "Error"):
 * - `forbidden` — 403: this identity owns no account (`account-owner-only`), so there is no inbox to show;
 * - `not-found` — 404: the notice is not this user's any more (another account's, pruned, or from before they joined);
 * - `offline` — no answer; `session-expired` — Access wants a new login (the app root takes over);
 * - `error` — anything else, a body of the wrong shape included.
 */
export type NoticeFailureKind = 'forbidden' | 'not-found' | 'offline' | 'session-expired' | 'error';

export interface NoticeFailure {
  readonly kind: NoticeFailureKind;
  /** Our problem slug, when the answer was one of our problems. */
  readonly slug: string | null;
}

/** Branches on the status and the problem slug only, never on `title` or `detail`; a non-HTTP error is rethrown. */
export function noticeFailureOf(error: unknown): NoticeFailure {
  if (error instanceof UnexpectedNoticeResponse) {
    return { kind: 'error', slug: null };
  }
  if (!(error instanceof HttpErrorResponse)) {
    throw error;
  }
  // Before the status-0 check: Access's redirect arrives as an opaque status 0 while the network works (#367).
  if (isAccessSessionExpired(error, error.error)) {
    return { kind: 'session-expired', slug: null };
  }
  const problem = httpProblemOf(error);
  switch (problem.status) {
    case 0:
      return { kind: 'offline', slug: problem.slug };
    case 403:
      return { kind: 'forbidden', slug: problem.slug };
    case 404:
      return { kind: 'not-found', slug: problem.slug };
    default:
      return { kind: 'error', slug: problem.slug };
  }
}

export function isUnreadNotice(notice: AccountNoticeDto): boolean {
  return notice.readAt === null;
}

/** The list with `id` marked read at `at`; an id not in it, or one already read, leaves the list as it was. */
export function withNoticeRead(
  notices: readonly AccountNoticeDto[],
  id: string,
  at: string,
): readonly AccountNoticeDto[] {
  return notices.map((notice) =>
    notice.id === id && notice.readAt === null ? { ...notice, readAt: at } : notice,
  );
}

/** The list with every unread notice marked read at `at`. */
export function withAllNoticesRead(
  notices: readonly AccountNoticeDto[],
  at: string,
): readonly AccountNoticeDto[] {
  return notices.map((notice) => (notice.readAt === null ? { ...notice, readAt: at } : notice));
}

/** The badge shows counts up to this, then "9+" (UX note "Unread"). */
export const NOTICE_BADGE_MAX = 9;

/** What the badge reads: the count, formatted by the caller's `format`, or "9+" above `NOTICE_BADGE_MAX`. */
export function noticeBadgeTextOf(count: number, format: (n: number) => string): string {
  return count > NOTICE_BADGE_MAX ? `${format(NOTICE_BADGE_MAX)}+` : format(count);
}

/** Notices created this close to the first of a run belong to one burst (UX note "Many at once"). */
export const NOTICE_BURST_MS = 60_000;

/** A run of notices from one burst, in list order; a group of one is an ordinary row. */
export interface NoticeGroup {
  /** The first notice's id: stable while the group keeps its head. */
  readonly key: string;
  readonly notices: readonly AccountNoticeDto[];
}

function timeOf(notice: AccountNoticeDto): number {
  const at = Date.parse(notice.createdAt);
  return Number.isNaN(at) ? 0 : at;
}

/**
 * The list cut into bursts, its order kept (the Worker's: unread first, then newest): a notice joins the run before
 * it when both are unread or both read, and it was created within `NOTICE_BURST_MS` of the run's first notice. Read
 * state splits a burst so the unread part stays on top; each notice is still marked read on its own.
 */
export function noticeGroupsOf(
  notices: readonly AccountNoticeDto[],
  burstMs: number = NOTICE_BURST_MS,
): readonly NoticeGroup[] {
  const groups: { key: string; head: AccountNoticeDto; notices: AccountNoticeDto[] }[] = [];
  for (const notice of notices) {
    const last = groups.at(-1);
    if (
      last !== undefined &&
      isUnreadNotice(last.head) === isUnreadNotice(notice) &&
      Math.abs(timeOf(last.head) - timeOf(notice)) <= burstMs
    ) {
      last.notices.push(notice);
    } else {
      groups.push({ key: notice.id, head: notice, notices: [notice] });
    }
  }
  return groups.map(({ key, notices: rows }) => ({ key, notices: rows }));
}
