import { HttpErrorResponse } from '@angular/common/http';
import { PROBLEM_TYPE_PREFIX } from '@shared/contracts';
import { TimeoutError } from 'rxjs';
import { scheduleFailureOf } from './schedule-failure';

const problem = (status: number, slug: string, extensions: Record<string, unknown> = {}) =>
  new HttpErrorResponse({
    status,
    error: { type: `${PROBLEM_TYPE_PREFIX}${slug}`, title: 'Refused', status, ...extensions },
    url: '/api/v1/projects/p/schedule',
  });

describe('scheduleFailureOf', () => {
  it('tells the consent refusal from an invalid body, keeping the field', () => {
    expect(scheduleFailureOf(problem(422, 'schedule-consent-required'))).toEqual({
      kind: 'consent-required',
      field: null,
    });
    expect(scheduleFailureOf(problem(422, 'schedule-invalid', { field: 'entries[0].time' }))).toEqual({
      kind: 'invalid',
      field: 'entries[0].time',
    });
  });

  it('maps 403, a timeout and anything else', () => {
    expect(scheduleFailureOf(problem(403, 'owner-only')).kind).toBe('forbidden');
    expect(scheduleFailureOf(new TimeoutError()).kind).toBe('timeout');
    expect(scheduleFailureOf(new Error('x')).kind).toBe('error');
  });
});
