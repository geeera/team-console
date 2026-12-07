import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { PROBLEM_TYPE_PREFIX } from '@shared/contracts';
import { TimeoutError } from 'rxjs';
import { designBoardFailureOf } from './design-board.api';

const problem = (slug: string, status: number) => ({
  type: `${PROBLEM_TYPE_PREFIX}${slug}`,
  title: slug,
  status,
});

describe('designBoardFailureOf', () => {
  it.each([
    ['no answer at all', new HttpErrorResponse({ status: 0, error: new ProgressEvent('error') }), 'offline'],
    ['GitHub asking to wait', new HttpErrorResponse({ status: 429 }), 'rate-limited'],
    [
      'the rate-limit problem on a 403',
      new HttpErrorResponse({ status: 403, error: problem('github-rate-limit', 403) }),
      'rate-limited',
    ],
    [
      'the app not installed',
      new HttpErrorResponse({ status: 409, error: problem('github-app-not-installed', 409) }),
      'not-installed',
    ],
    ['a server error', new HttpErrorResponse({ status: 502 }), 'unavailable'],
    ['a read that never answered', new TimeoutError(), 'unavailable'],
    ['a bug', new Error('boom'), 'unavailable'],
  ])('words %s', (_, error, failure) => {
    expect(designBoardFailureOf(error)).toBe(failure);
  });

  it('never calls an expired Access session «offline»: the app root shows the sign-in for it', () => {
    const expired = new HttpErrorResponse({
      status: 401,
      headers: new HttpHeaders({ 'Content-Type': 'text/html' }),
      error: '<html>Sign in</html>',
    });
    expect(designBoardFailureOf(expired)).toBe('unavailable');
  });
});
