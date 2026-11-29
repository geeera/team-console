import { HttpErrorResponse } from '@angular/common/http';
import type { AccountNoticeDto } from '@shared/contracts';
import { isUnreadNotice, noticeFailureOf, withAllNoticesRead, withNoticeRead } from './notice.model';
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
