import { HttpErrorResponse } from '@angular/common/http';
import type { AccountNoticeDto } from '@shared/contracts';
import {
  isUnreadNotice,
  noticeBadgeTextOf,
  noticeFailureOf,
  noticeGroupsOf,
  withAllNoticesRead,
  withNoticeRead,
} from './notice.model';
import { UnexpectedNoticeResponse } from './notices.api';

const problem = (status: number, slug: string): HttpErrorResponse =>
  new HttpErrorResponse({
    status,
    error: { type: `https://team-console/problems/${slug}`, title: 'x', status },
  });

const notice = (id: string, readAt: string | null = null): AccountNoticeDto => ({
  id,
  accountId: '01M6YSNJ000000000000000001',
  kind: 'runner.scope_serving',
  payload: { projectSlug: 'storify', trigger: 'created', runnerCount: 1 },
  createdAt: '2026-11-20T10:00:00.000Z',
  readAt,
});

describe('noticeFailureOf', () => {
  it('maps the status and slug the Worker answers, and a wrong shape to error', () => {
    expect(noticeFailureOf(problem(403, 'account-owner-only'))).toEqual({
      kind: 'forbidden',
      slug: 'account-owner-only',
    });
    expect(noticeFailureOf(problem(404, 'notice-not-found'))).toEqual({
      kind: 'not-found',
      slug: 'notice-not-found',
    });
    expect(noticeFailureOf(new HttpErrorResponse({ status: 0 }))).toEqual({ kind: 'offline', slug: null });
    expect(noticeFailureOf(problem(500, 'internal'))).toEqual({ kind: 'error', slug: 'internal' });
    expect(noticeFailureOf(new UnexpectedNoticeResponse('/x'))).toEqual({ kind: 'error', slug: null });
  });

  it('rethrows anything that is not an answer', () => {
    expect(() => noticeFailureOf(new TypeError('bug'))).toThrow(TypeError);
  });
});

describe('read marks on the list', () => {
  it('marks one unread notice and leaves the others, a read one and an unknown id as they were', () => {
    const rows = [notice('a'), notice('b', '2026-11-21T00:00:00.000Z'), notice('c')];
    const marked = withNoticeRead(rows, 'a', '2026-11-22T00:00:00.000Z');
    expect(marked.map((row) => row.readAt)).toEqual([
      '2026-11-22T00:00:00.000Z',
      '2026-11-21T00:00:00.000Z',
      null,
    ]);
    expect(withNoticeRead(rows, 'b', '2026-11-22T00:00:00.000Z')).toEqual(rows);
    expect(withNoticeRead(rows, 'zz', '2026-11-22T00:00:00.000Z')).toEqual(rows);
    expect(rows[0]?.readAt).toBeNull();
  });

  it('marks every unread notice at once', () => {
    const rows = [notice('a'), notice('b', '2026-11-21T00:00:00.000Z')];
    expect(withAllNoticesRead(rows, '2026-11-22T00:00:00.000Z').map((row) => row.readAt)).toEqual([
      '2026-11-22T00:00:00.000Z',
      '2026-11-21T00:00:00.000Z',
    ]);
    expect(isUnreadNotice(notice('a'))).toBe(true);
    expect(isUnreadNotice(notice('a', '2026-11-21T00:00:00.000Z'))).toBe(false);
  });
});

describe('noticeBadgeTextOf', () => {
  const plain = (n: number): string => String(n);

  it('shows the count up to 9, then 9+', () => {
    expect(noticeBadgeTextOf(0, plain)).toBe('0');
    expect(noticeBadgeTextOf(9, plain)).toBe('9');
    expect(noticeBadgeTextOf(10, plain)).toBe('9+');
    expect(noticeBadgeTextOf(250, plain)).toBe('9+');
  });
});

describe('noticeGroupsOf', () => {
  const at = (id: string, createdAt: string, readAt: string | null = null): AccountNoticeDto => ({
    ...notice(id, readAt),
    createdAt,
  });

  it('keeps a lone notice as a group of one', () => {
    const groups = noticeGroupsOf([at('a', '2026-11-20T10:00:00.000Z')]);
    expect(groups).toEqual([{ key: 'a', notices: [expect.objectContaining({ id: 'a' })] }]);
  });

  it('groups a burst within a minute of its first notice and starts a new group after it', () => {
    const groups = noticeGroupsOf([
      at('a', '2026-11-20T10:01:00.000Z'),
      at('b', '2026-11-20T10:00:40.000Z'),
      at('c', '2026-11-20T10:00:00.000Z'),
      at('d', '2026-11-20T09:59:59.000Z'),
    ]);
    expect(groups.map((group) => group.notices.map((row) => row.id))).toEqual([['a', 'b', 'c'], ['d']]);
    expect(groups.map((group) => group.key)).toEqual(['a', 'd']);
  });

  it('splits a burst by read state, so the unread part stays on top on its own', () => {
    const groups = noticeGroupsOf([
      at('a', '2026-11-20T10:00:10.000Z'),
      at('b', '2026-11-20T10:00:05.000Z', '2026-11-21T00:00:00.000Z'),
      at('c', '2026-11-20T10:00:00.000Z', '2026-11-21T00:00:00.000Z'),
    ]);
    expect(groups.map((group) => group.notices.map((row) => row.id))).toEqual([['a'], ['b', 'c']]);
  });

  it('answers no groups for no notices', () => {
    expect(noticeGroupsOf([])).toEqual([]);
  });
});
