import { problem, type ProblemExtensionValue, type WorkerContext } from '@worker/core';
import type { ApiEnv } from '../env';
import { heldJobOf, lostWriteRefusal, type RunnerIdentity } from './runner-jobs';

/** What the routes that hand a runner a GitHub token share (#1371, #1695): their answers, never who may have one. */

export type TokenRouteContext = WorkerContext<ApiEnv>;

/** Every answer of these routes: a token, or the record of what one did, is never kept by a cache. */
export function noStore(c: TokenRouteContext): void {
  c.header('Cache-Control', 'no-store');
}

const TITLES = {
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  429: 'Too Many Requests',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
} as const;

export function refused<Type extends string>(
  c: TokenRouteContext,
  type: Type,
  status: keyof typeof TITLES,
  detail: string,
  extensions?: Record<string, ProblemExtensionValue>,
  retryAfter?: number,
): Response {
  return problem(c, {
    type,
    title: TITLES[status],
    status,
    detail,
    ...(extensions === undefined ? {} : { extensions }),
    ...(retryAfter === undefined ? {} : { retryAfter }),
  });
}

/** The job ended under the request (a cancel, a lapse, a narrowing, a revoke): answered as the job's own routes do. */
export async function lostOrChanged(
  c: TokenRouteContext,
  runner: RunnerIdentity,
  jobId: string,
  now: string,
): Promise<Response> {
  const held = await heldJobOf(c, runner, now);
  return held instanceof Response ? held : lostWriteRefusal(c, runner, jobId, now);
}

/** The body of a request that takes no members: `undefined` for none, or a value the input check refuses. */
export async function emptyBodyOf(c: TokenRouteContext): Promise<unknown> {
  const raw = await c.req.text();
  if (raw.trim() === '') {
    return undefined;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    // Malformed JSON is the client's input, answered as a validation problem; the parser's message is dropped.
    return null;
  }
}
