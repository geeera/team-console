import type { HttpProblem } from './http-problem';

/** The wait when a rate-limited answer names no usable Retry-After; GitHub's docs say to wait at least a minute. */
export const DEFAULT_RETRY_AFTER_SECONDS = 60;

/** When a rate-limited call may run again (ISO): `now` plus the answer's Retry-After, else the default wait. */
export function retryAtOf(problem: Pick<HttpProblem, 'retryAfterSeconds'> | null, now: number): string {
  const seconds = problem?.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS;
  return new Date(now + seconds * 1000).toISOString();
}
